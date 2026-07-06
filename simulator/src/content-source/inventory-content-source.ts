import type { InventoryItemView, InventoryStance } from '@socialsim/shared';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import { TopicRegistry, allowedStancesFor, topicRelationOf } from '../systems/sm/topic-registry.js';
import { modeForIntent } from '../systems/sm/content.js';
import { req } from '../systems/sm/util.js';
import type { ReplyIntent } from '../state/inner-state.js';

/**
 * 库存内容来源（L5-3，设计 m5-content-production.md §3/§6 + bridge §6.4 的 inventory 实现）：
 * 从 LLM 预生成库存领一条成品当正文——批量预生成是世界成文内容的主体，模板池只做兜底。
 *
 * - 顶层帖（动作请求 topic=null、由来源自选）：按话题注册表判资格（账号兴趣与受众词交集）与立场门
 *   （自家不骂/对家只踩/路人随意），随机挑一个有货的话题领一条；发出的帖打上 topic{scene=话题名}，
 *   使别人回它时（回复请求继承父帖话题）能精确匹配同话题的回复库存——词汇闭环在此成立。
 * - 回复：按父帖话题名精确匹配 + intent↔stance 严格对位（仅 earnest 无货时退 neutral——
 *   neutral 本就是"不针对谁"的中性发言）。父帖无话题（真人帖/LLM 帖/模板水贴）→ 无货可领，返回 null。
 * - 复用闸两道（同条目最低重复间隔 + 次数封顶退役）在领取时结算，从机制上杜绝撞车。
 */
export class InventoryContentSource implements ContentSource {
  /** per-账号-per-话题 上次发散装顶层帖的模拟时间（`userId|话题名`→simNow）：拉取路径节流，防同号反复刷同话题。随会话重建。 */
  private lastStandaloneBy = new Map<string, number>();
  constructor(private store: NpcStateStore, private topics: TopicRegistry) {}

  render(request: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    if (request.shape === 'standalone') return Promise.resolve(this.renderStandalone(request, ctx, rng));
    if (request.shape === 'reply') return Promise.resolve(this.renderReply(request, ctx, rng));
    return Promise.resolve(null); // 库存无 quote 形态
  }

  private renderStandalone(request: ContentRequest, ctx: EngineCtx, rng: () => number): RenderedContent | null {
    const { entity } = request;
    const reuseMs = req<number>(ctx.tuning, 'inventory.reuseIntervalSimMin') * 60_000;
    const maxUses = req<number>(ctx.tuning, 'inventory.maxUses');
    const lang = entity.profile.language ?? ctx.worldLanguage; // 账号只发自己语言的库存（缺则世界默认；均缺=不限）
    const accountGapMs = req<number>(ctx.tuning, 'inventory.looseChatter.accountTopicGapSimMin') * 60_000;
    // 有资格的话题（资格 + 立场门），随机顺序逐个试到领到货为止。
    const candidates = this.topics
      .all()
      // 活跃/热门话题(topical)的散装顶层帖由 ActiveTopicChatter 推送式错峰发（状态机号优先→氛围号补位、宁缺毋滥），
      // 拉取路径不碰——否则唯一够资格的号会把该话题顶层帖反复领个够（L5-5 修的病根）。长青话题仍走此拉取路径。
      .filter((t) => t.lifespan !== 'topical')
      .map((t) => ({ topic: t, stances: allowedStancesFor(topicRelationOf(t, entity.profile.factions, entity.profile.interests, ctx.rivals)) }))
      .filter((c) => c.stances.length > 0)
      // per-账号-per-话题 节流：发过某话题顶层帖后隔 accountTopicGapSimMin 才能再发同话题（避免同号反复刷同一长青话题）。
      .filter((c) => ctx.simNow - (this.lastStandaloneBy.get(`${entity.profile.userId}|${c.topic.name}`) ?? -Infinity) >= accountGapMs);
    for (const c of shuffled(candidates, rng)) {
      const leasable = this.store.listLeasableInventory(c.topic.name, 'standalone', c.stances, ctx.simNow, reuseMs, lang);
      const item = pick(leasable, rng);
      if (!item) continue;
      this.store.markInventoryUse(item.id, ctx.simNow, maxUses);
      this.lastStandaloneBy.set(`${entity.profile.userId}|${c.topic.name}`, ctx.simNow);
      return this.toRendered(item, c.topic.name, ctx);
    }
    return null;
  }

  private renderReply(request: ContentRequest, ctx: EngineCtx, rng: () => number): RenderedContent | null {
    const topicName = request.topic?.scene;
    if (!topicName || !this.topics.get(topicName)) return null; // 父帖话题不是库存话题（作品维度/无话题）→ 没这货架
    const intent: ReplyIntent = request.intent ?? 'earnest';
    const reuseMs = req<number>(ctx.tuning, 'inventory.reuseIntervalSimMin') * 60_000;
    const maxUses = req<number>(ctx.tuning, 'inventory.maxUses');
    // 立场严格对位；earnest 无货可用 neutral 顶（其余立场不互换——罐头嘲讽当认真聊是穿帮）。
    const stances: InventoryStance[] = intent === 'earnest' ? ['earnest', 'neutral'] : [intent];
    const lang = request.entity.profile.language ?? ctx.worldLanguage; // 回复也只领自己语言的库存
    const leasable = this.store.listLeasableInventory(topicName, 'reply', stances, ctx.simNow, reuseMs, lang);
    // 严格档优先：先试 intent 原档，原档空了才动兜底档。
    const exact = leasable.filter((i) => i.stance === intent);
    const item = pick(exact, rng) ?? pick(leasable, rng);
    if (!item) return null;
    this.store.markInventoryUse(item.id, ctx.simNow, maxUses);
    const out = this.toRendered(item, topicName, ctx);
    if (request.topic) out.topic = request.topic; // 回复沿父帖话题（含 bindings），不重造
    return out;
  }

  private toRendered(item: InventoryItemView, topicName: string, _ctx: EngineCtx): RenderedContent {
    const out: RenderedContent = {
      text: item.text,
      source: 'inventory',
      scene: topicName,
      topic: { scene: topicName, bindings: {} },
    };
    // 立场翻成池「模式」维度词（attack→挑衅 等），供轨迹/检视器与"这帖在骂人吗"判定沿用同一词汇；neutral 无模式。
    if (item.stance !== 'neutral') out.mode = modeForIntent(item.stance, _ctx.tuning);
    return out;
  }
}

function shuffled<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function pick<T>(arr: T[], rng: () => number): T | null {
  if (!arr.length) return null;
  return arr[Math.floor(rng() * arr.length)] ?? null;
}
