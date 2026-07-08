import type { InventoryPackageNode } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore, PublishPlan, PublishPlanNode, PublishProgressEntry } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import { TopicRegistry } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec, type Poster } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import type { AttentionTier } from './sm/attention.js';
import { req } from './sm/util.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { logger } from '../logger.js';

/**
 * 结构化打包发布器（v2 主人执行，设计 m5-content-production.md §3.5/§4）：把库存里的"热帖 + 配套回复树"
 * 整串按楼层关系发到真站——生成与发布解耦的发布端。
 *
 * - 整体按楼层关系发布，不拆散：树拍平成楼层序列（父楼永远先于子楼），每楼挂 replyToId。
 * - 错峰：楼与楼之间隔随机模拟时间（tuning inventory.packageFloorGapSimMin），不一秒冒一整串。
 * - **各楼说话人生成时已绑定**（角色表随树入库），发布只执行不挑人：
 *   speaker=名单成员（sim 实体或册内号）；newPersona=戏剧当事人，发布到该楼时实体化为专属号入册
 *   （这场事的后续内容都归它）；op=楼主再发言（解析为根楼实际账号——同人多楼是生成时排定的戏）。
 *   绑定的主人真不可用（登录失败/册上消失）→ **现造一个氛围号顶上**（素描跟着楼走，内容不错位）。
 * - 进度持久化（npc-state.db inventory_publish 表）：发一半重启接着发，不重发不跳楼。
 * - 打包条目建计划即消费退役（一套只发一次），天然防重复建计划；v2 前的无主旧打包就地作废。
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

  /** 有未发布的打包且并发有余量 → 建发布计划。话题退潮的僵尸打包与 v2 前的无主旧打包就地作废（清队列）。 */
  private maybeStartPlan(simNow: number): void {
    const item = this.store.pickUnpublishedPackage();
    if (!item?.pkg) return;
    const topic = this.topics.get(item.topic);
    if (!topic) {
      // 话题已退潮/消失——该打包内容已死。退役它免得堵住队列（pickUnpublishedPackage 取最老的一条，
      // 僵尸打包不退役会让所有更新的打包永远排在后面取不到）。
      this.store.consumeInventory(item.id, simNow);
      logger.info(`打包「${item.topic}」话题已不在注册表，作废该僵尸打包（清理队列）`);
      return;
    }
    if (!item.pkg.speaker && !item.pkg.newPersona) {
      // v2 前的无主旧打包：发布时挑人已退役，无主内容按作废处理（不回落无主发布）。
      this.store.consumeInventory(item.id, simNow);
      logger.info(`打包「${item.topic}」#${item.id} 是 v2 前的无主旧数据，作废`);
      return;
    }
    const nodes = flattenPackage(item.pkg);
    this.store.consumeInventory(item.id, simNow); // 打包一套只发一次，建计划即退役
    const planId = this.store.createPublishPlan(item.id, item.topic, nodes, simNow, simNow, item.language);
    if (planId === null) return;
    // 审计带上各楼正文与说话人（观测面板要能看到这串到底要发什么；items 形与补货审计一致供面板卡片渲染）。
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
          owner: n.op ? '楼主' : n.newPersona ? `现造：${n.newPersona.sketch}` : `@${n.speaker ?? '?'}`,
          text: n.text,
        })),
      }),
    });
    logger.info(`📤 打包发布开工「${item.topic}」：共 ${nodes.length} 楼（计划 #${planId}）`);
  }

  /** 发下一楼。发布失败不推进进度、延后重试；说话人彻底解析不出（含现造失败）跳过该楼连带子树。 */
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

    const publisher = await this.resolvePoster(node, plan, rng);
    if (!publisher) {
      progress.push(null);
      logger.info(`打包发布「${plan.topic}」第 ${idx + 1} 楼说话人解析不出（${node.op ? '楼主' : node.speaker ?? '现造'}），跳过`);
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
      // 打包串根 = 高档热帖（供级联现写批补挂延迟反应、并放行回复数注水）。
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
    const topicInfo = this.topics.get(plan.topic);
    this.ambient.markUsed(publisher.profile.userId, simNow, topicInfo, node.stance); // 册内号露脸+立场记账（sim/非册内静默）
    this.ambient.recordPublished(publisher.profile.userId, node.text);
    logger.info(`📤 打包发布「${plan.topic}」第 ${idx + 1}/${plan.nodes.length} 楼 by ${publisher.profile.displayName}：「${node.text}」`);
    // 打包串根（高档热帖）额外排级联回复（自带回复树之外的延迟反应，§5.1 高档=打包自带+级联补挂）。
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

  /**
   * 解析本楼说话人为可发帖账号（v2 绑定执行，不挑人）：
   *  op → 根楼实际账号；newPersona → 现造专属号入册（素描跟楼走）；speaker → sim 实体或册内号。
   *  绑定主人不可用（登录失败/册上消失）→ 现造氛围号顶上（带原素描则内容仍对位）。
   */
  private async resolvePoster(node: PublishPlanNode, plan: PublishPlan, rng: () => number): Promise<Poster | null> {
    if (node.op) {
      const root = plan.progress[0];
      if (!root) return null; // 根楼没发出去，楼主无从谈起
      return this.posterOfUserId(root.userId);
    }
    if (node.newPersona) {
      const entry = await this.ambient.mintWithSketch(node.newPersona.sketch, plan.language, rng);
      return entry ? this.ambient.posterOf(entry.userId) : null;
    }
    if (node.speaker) {
      const key = node.speaker.toLowerCase();
      for (const e of this.entityMap.values()) {
        if (e.profile.handle.toLowerCase() === key) return e.auth?.token ? (e as Poster) : null;
      }
      const entry = this.ambient.findByHandle(node.speaker);
      const poster = entry ? this.ambient.posterOf(entry.userId) : null;
      if (poster) return poster;
      // 主人不可用：现造顶上，素描跟着楼走（entry 还在但登录失败时沿用其素描）。
      const minted = await this.ambient.mintWithSketch(entry?.sketch ?? '', plan.language, rng);
      return minted ? this.ambient.posterOf(minted.userId) : null;
    }
    return null; // 旧计划的无绑定楼（v2 前数据）：跳过
  }

  private posterOfUserId(userId: string): Poster | null {
    const e = this.entityMap.get(userId);
    if (e) return e.auth?.token ? (e as Poster) : null;
    return this.ambient.posterOf(userId);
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
}

/** 打包树拍平成楼层序列（先根、再逐层：父楼索引恒小于子楼索引，按序发布即楼层关系完整）。说话人随节点带走。 */
export function flattenPackage(pkg: InventoryPackageNode): PublishPlanNode[] {
  const toNode = (n: InventoryPackageNode, parentIdx: number): PublishPlanNode => ({
    text: n.text,
    stance: n.stance,
    ...(n.genre ? { genre: n.genre } : {}),
    ...(n.speaker ? { speaker: n.speaker } : {}),
    ...(n.newPersona ? { newPersona: n.newPersona } : {}),
    ...(n.op ? { op: true } : {}),
    parentIdx,
  });
  const out: PublishPlanNode[] = [toNode(pkg, -1)];
  const walk = (nodes: InventoryPackageNode[] | undefined, parentIdx: number): void => {
    for (const n of nodes ?? []) {
      out.push(toNode(n, parentIdx));
      walk(n.replies, out.length - 1);
    }
  };
  walk(pkg.replies, 0);
  return out;
}
