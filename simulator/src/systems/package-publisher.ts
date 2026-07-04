import type { InventoryPackageNode } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore, PublishPlan, PublishPlanNode, PublishProgressEntry } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, topicRelationOf } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 结构化打包发布器（L5-3，设计 m5-content-production.md §3.5/§4）：把库存里的"热帖 + 配套回复树"
 * 整串按楼层关系发到真站——生成与发布解耦的发布端。
 *
 * - 整体按楼层关系发布，不拆散：树拍平成楼层序列（父楼永远先于子楼），每楼挂 replyToId。
 * - 错峰：楼与楼之间隔随机模拟时间（tuning inventory.packageFloorGapSimMin），不一秒冒一整串。
 * - 账号分派：每楼发布时现挑（晚绑定）——立场与人设相容（自家不骂/对家只踩/路人随意，
 *   同话题注册表的立场门）、相邻楼尽量不同号；某楼无相容账号则连同子树跳过，不强行插戏。
 * - 进度持久化（npc-state.db inventory_publish 表）：发一半重启接着发，不重发不跳楼。
 * - 打包条目建计划即记取用退役（一套只发一次），天然防重复建计划。
 */
export class PackagePublisher implements System {
  readonly name = 'PackagePublisher';

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private store: NpcStateStore,
    private trace: TraceSink,
    private runtime: WorldRuntime,
    private entityMap: Map<string, Entity>,
    private rivals: FactionRivals,
    private topics: TopicRegistry,
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const simNow = tick.simTime;
    const rng = this.runtime.rngFor('package-publisher', tick.tickNumber);
    const plans = this.store.listActivePublishPlans();
    for (const plan of plans) {
      if (plan.nextAtSim <= simNow) await this.publishNext(plan, simNow, rng);
    }
    const maxConcurrent = req<number>(this.tuning, 'inventory.packageMaxConcurrent');
    if (plans.length < maxConcurrent) this.maybeStartPlan(simNow);
  }

  /** 有未发布的打包且并发有余量 → 建发布计划（根楼立即到期）。 */
  private maybeStartPlan(simNow: number): void {
    const item = this.store.pickUnpublishedPackage();
    if (!item?.pkg) return;
    const topic = this.topics.get(item.topic);
    if (!topic) return; // 话题已不在注册表（退潮/文件删除）——条目留着，等 retireInventoryByTopicId 收走
    // 根楼都没人能发（受众没写/没相容账号）就先不动它，下轮再看——账号或受众词补上即自然开工。
    if (!this.pickPublisher(item.topic, item.pkg.stance, [], () => 0.5)) return;
    const nodes = flattenPackage(item.pkg);
    this.store.markInventoryUse(item.id, simNow, 1); // 打包一套只发一次，建计划即退役
    const planId = this.store.createPublishPlan(item.id, item.topic, nodes, simNow, simNow);
    if (planId === null) return;
    this.trace.emitAgentLog({
      at: Date.now(),
      simTime: simNow,
      kind: 'batch',
      taskLabel: `Publish:${item.topic}`,
      summary: `打包发布计划 #${planId}：${nodes.length} 楼`,
      detail: JSON.stringify({ itemId: item.id, topic: item.topic, floors: nodes.length }),
    });
    logger.info(`📤 打包发布开工「${item.topic}」：共 ${nodes.length} 楼（计划 #${planId}）`);
  }

  /** 发下一楼。发布失败不推进进度、延后重试；无相容账号跳过该楼（子树随之跳过）。 */
  private async publishNext(plan: PublishPlan, simNow: number, rng: () => number): Promise<void> {
    const idx = plan.progress.length;
    const node = plan.nodes[idx];
    if (!node) {
      this.store.advancePublishPlan(plan.id, plan.progress, plan.nextAtSim, 'done');
      return;
    }
    const parent = node.parentIdx >= 0 ? plan.progress[node.parentIdx] : undefined;
    const progress: PublishProgressEntry[] = [...plan.progress];

    // 父楼被跳过 → 本楼无处可挂，连带跳过。
    if (node.parentIdx >= 0 && !parent) {
      progress.push(null);
      this.finishStep(plan, progress, simNow, rng);
      return;
    }

    const lastAuthor = [...plan.progress].reverse().find((p) => p !== null)?.userId;
    const publisher = this.pickPublisher(plan.topic, node.stance, [parent?.userId, lastAuthor], rng);
    if (!publisher) {
      progress.push(null);
      logger.info(`打包发布「${plan.topic}」第 ${idx + 1} 楼无立场相容账号（stance=${node.stance}），跳过`);
      this.finishStep(plan, progress, simNow, rng);
      return;
    }

    const rootPost = plan.progress[0];
    const spec: CommitSpec = {
      text: node.text,
      shape: node.parentIdx === -1 ? 'standalone' : 'reply',
      scene: plan.topic,
      topic: { scene: plan.topic, bindings: {} },
      source: 'inventory',
      ...(node.stance !== 'neutral' ? { mode: modeForIntent(node.stance, this.tuning), intent: node.stance } : {}),
      ...(node.parentIdx >= 0
        ? {
            replyToId: parent!.postId,
            rootId: rootPost?.postId ?? parent!.postId,
            sentiment: node.stance === 'attack' || node.stance === 'mock' ? ('hostile' as const) : node.stance === 'support' ? ('friendly' as const) : ('neutral' as const),
          }
        : {}),
    };
    const cctx: CommitCtx = {
      api: this.api,
      tuning: this.tuning,
      store: this.store,
      trace: this.trace,
      runtime: this.runtime,
      simNow,
      log: (m) => logger.info(m),
    };
    const r = await commitPost(publisher, spec, cctx);
    if (!r) {
      // 发布失败（网络/token）：不推进，延后按同样的间隔重试。
      this.store.advancePublishPlan(plan.id, plan.progress, simNow + this.sampleGapMs(rng), 'active');
      return;
    }
    progress.push({ postId: r.id, userId: publisher.profile.userId });
    logger.info(`📤 打包发布「${plan.topic}」第 ${idx + 1}/${plan.nodes.length} 楼 by ${publisher.profile.displayName}：「${node.text}」`);
    this.finishStep(plan, progress, simNow, rng);
  }

  private finishStep(plan: PublishPlan, progress: PublishProgressEntry[], simNow: number, rng: () => number): void {
    const done = progress.length >= plan.nodes.length;
    this.store.advancePublishPlan(plan.id, progress, simNow + this.sampleGapMs(rng), done ? 'done' : 'active');
    if (done) logger.info(`📤 打包发布完工「${plan.topic}」：${progress.filter(Boolean).length}/${plan.nodes.length} 楼落地`);
  }

  private sampleGapMs(rng: () => number): number {
    const gap = req<{ min: number; max: number }>(this.tuning, 'inventory.packageFloorGapSimMin');
    return (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000;
  }

  /**
   * 晚绑定挑发布账号：pure_sim + 已登录 + 立场门放行；软排除（相邻楼/父楼作者尽量不同号）——
   * 先排掉全部 avoid，排空则只排父楼作者（avoid[0]），再排空放宽到全体（候选太少时不硬卡）。
   */
  private pickPublisher(topicName: string, stance: PublishPlanNode['stance'], avoid: Array<string | undefined>, rng: () => number): Entity | null {
    const topic = this.topics.get(topicName);
    if (!topic) return null;
    const all = [...this.entityMap.values()].filter((e) => {
      if (e.profile.drivingMode !== 'pure_sim' || !e.auth?.token) return false;
      const rel = topicRelationOf(topic, e.profile.factions, e.profile.interests, this.rivals);
      return allowedStancesFor(rel).includes(stance);
    });
    if (!all.length) return null;
    const avoidSet = new Set(avoid.filter((x): x is string => x !== undefined));
    const strict = all.filter((e) => !avoidSet.has(e.profile.userId));
    const parentOnly = avoid[0] !== undefined ? all.filter((e) => e.profile.userId !== avoid[0]) : all;
    const pool = strict.length ? strict : parentOnly.length ? parentOnly : all;
    return pool[Math.floor(rng() * pool.length)] ?? null;
  }
}

/** 打包树拍平成楼层序列（先根、再逐层：父楼索引恒小于子楼索引，按序发布即楼层关系完整）。 */
export function flattenPackage(pkg: InventoryPackageNode): PublishPlanNode[] {
  const out: PublishPlanNode[] = [{ text: pkg.text, stance: pkg.stance, ...(pkg.genre ? { genre: pkg.genre } : {}), parentIdx: -1 }];
  const walk = (nodes: InventoryPackageNode[] | undefined, parentIdx: number): void => {
    for (const n of nodes ?? []) {
      out.push({ text: n.text, stance: n.stance, ...(n.genre ? { genre: n.genre } : {}), parentIdx });
      walk(n.replies, out.length - 1);
    }
  };
  walk(pkg.replies, 0);
  return out;
}
