import type { InventoryPackageNode } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore, PublishPlan, PublishPlanNode, PublishProgressEntry } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, topicRelationOf } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec, type Poster } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import type { AttentionTier } from './sm/attention.js';
import { req } from './sm/util.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { logger } from '../logger.js';

/**
 * 结构化打包发布器（L5-3，设计 m5-content-production.md §3.5/§4）：把库存里的"热帖 + 配套回复树"
 * 整串按楼层关系发到真站——生成与发布解耦的发布端。
 *
 * - 整体按楼层关系发布，不拆散：树拍平成楼层序列（父楼永远先于子楼），每楼挂 replyToId。
 * - 错峰：楼与楼之间隔随机模拟时间（tuning inventory.packageFloorGapSimMin），不一秒冒一整串。
 * - 账号分派（L5-3b 重做，见 devlog）：**先用够条件的状态机号**（立场门 + 本串没出现过），
 *   **不够才用纯氛围号补位**（冷却/防翻脸/现造，见 AmbientRoster），氛围号也凑不出才跳过该楼连带子树。
 *   本串同号至多出现一次（threadUsed 硬排除）——自言自语与一人刷屏由此结构性消失。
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
    private ambient: AmbientRoster,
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
    this.ambient.persist(); // 名册若有现造/记账变动即落盘
  }

  /** 有未发布的打包且并发有余量 → 建发布计划（各楼发布时晚绑定挑人，含氛围号补位，故不预检发布者）。 */
  private maybeStartPlan(simNow: number): void {
    const item = this.store.pickUnpublishedPackage();
    if (!item?.pkg) return;
    const topic = this.topics.get(item.topic);
    if (!topic) {
      // 话题已退潮/消失——该打包内容已死。退役它免得堵住队列（pickUnpublishedPackage 取最老的一条，
      // 僵尸打包不退役会让所有更新的打包永远排在后面取不到）。
      this.store.markInventoryUse(item.id, simNow, 1);
      logger.info(`打包「${item.topic}」话题已不在注册表，退役该僵尸打包（清理队列）`);
      return;
    }
    const nodes = flattenPackage(item.pkg);
    this.store.markInventoryUse(item.id, simNow, 1); // 打包一套只发一次，建计划即退役
    const planId = this.store.createPublishPlan(item.id, item.topic, nodes, simNow, simNow, item.language);
    if (planId === null) return;
    // 审计带上各楼正文（观测面板要能看到这串到底要发什么，不止 meta；items 形与补货审计一致供面板卡片渲染）。
    // kind='publish' 与补货 'batch' 分开（生成与发布是两类事，面板分开筛）。
    this.trace.emitAgentLog({
      at: Date.now(),
      simTime: simNow,
      kind: 'publish',
      taskLabel: `Publish:${item.topic}`,
      summary: `打包发布计划 #${planId}：${nodes.length} 楼`,
      detail: JSON.stringify({
        itemId: item.id,
        topic: item.topic,
        floors: nodes.length,
        items: nodes.map((n, i) => ({
          shape: i === 0 ? 'standalone' : `reply→${n.parentIdx === 0 ? '根帖' : `${n.parentIdx} 楼`}`,
          stance: n.stance,
          ...(n.genre ? { genre: n.genre } : {}),
          text: n.text,
        })),
      }),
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

    // 本串已用账号（含根帖/父楼作者）——同号一串至多一次，硬排除。
    const threadUsed = new Set(plan.progress.filter((p): p is NonNullable<PublishProgressEntry> => p !== null).map((p) => p.userId));
    const publisher = await this.pickPublisher(plan.topic, node.stance, threadUsed, simNow, rng, plan.language);
    if (!publisher) {
      progress.push(null);
      logger.info(`打包发布「${plan.topic}」第 ${idx + 1} 楼凑不出发布者（stance=${node.stance}），跳过`);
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
      // 打包串根 = 高档热帖（供级联轻度补挂散装库存回复、并放行回复数注水）。
      ...(node.parentIdx === -1 ? { attentionTier: req<AttentionTier>(this.tuning, 'attention.packagedRootTier') } : {}),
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
    this.ambient.recordPublished(publisher.profile.userId, node.text); // 册内号补记发言摘录（非册内静默忽略）
    logger.info(`📤 打包发布「${plan.topic}」第 ${idx + 1}/${plan.nodes.length} 楼 by ${publisher.profile.displayName}：「${node.text}」`);
    // 打包串根（高档热帖）额外排级联回复，散装库存补挂到自带回复树之外（§5.1 高档=打包自带+散装领取）。
    if (node.parentIdx === -1) {
      scheduleCascadeForPost({
        store: this.store,
        tuning: this.tuning,
        rng,
        simNow,
        tier: req<AttentionTier>(this.tuning, 'attention.packagedRootTier'),
        rootPostId: r.id,
        topic: plan.topic,
        ...(plan.language ? { language: plan.language } : {}),
      });
    }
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
   * 晚绑定挑发布者（L5-3b）：先够条件的状态机号（pure_sim + 已登录 + 立场门放行 + 本串没用过），
   * 有就用（世界里"真正的人"优先）；一个都没有才让氛围号名册补位（含冷却/防翻脸/现造）。
   * 都凑不出返回 null（调用方跳过该楼连带子树）。
   */
  private async pickPublisher(topicName: string, stance: PublishPlanNode['stance'], threadUsed: Set<string>, simNow: number, rng: () => number, language?: string): Promise<Poster | null> {
    const topic = this.topics.get(topicName);
    if (!topic) return null;
    // 有效语言：库存条目语言，缺则回落世界默认语言（账号同理）——只让"说这门语言"的号发这条库存。
    const wantLang = language ?? this.ambient.getDefaultLanguage();
    const sm = [...this.entityMap.values()].filter((e) => {
      if (e.profile.drivingMode !== 'pure_sim' || !e.auth?.token) return false;
      if (threadUsed.has(e.profile.userId)) return false;
      if ((e.profile.language ?? this.ambient.getDefaultLanguage()) !== wantLang) return false;
      const rel = topicRelationOf(topic, e.profile.factions, e.profile.interests, this.rivals);
      return allowedStancesFor(rel).includes(stance);
    });
    if (sm.length) return sm[Math.floor(rng() * sm.length)] ?? null;
    // 状态机号不够 → 氛围号补位，把库存语言传进 lease（缺则名册回落世界默认语言）。
    return this.ambient.lease(topic, stance, threadUsed, simNow, rng, language);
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
