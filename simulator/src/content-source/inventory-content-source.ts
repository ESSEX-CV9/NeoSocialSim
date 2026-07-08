import type { InventoryItemView } from '@socialsim/shared';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import { modeForIntent } from '../systems/sm/content.js';

/**
 * 库存内容来源（v2 主人执行，设计 m5-content-production.md §4/§6）：
 * pure_sim 状态机判定「该发了」时，领**自己名下**的库存条目当正文——条目生成时已绑定说话人，
 * 发布端只决定时机（此处的时机 = 他自己的作息与精力，FSM Composing 到点即领）。
 *
 * - 顶层帖：只领 owner=本人 的条目（资格与立场门在生成侧组名单时已判过，领取零判断）；
 *   条目一次性（consumeInventory 即刻退役——同人同话发两遍必穿帮）。旧无主条目永不被领（按作废处理）。
 * - 回复：不走库存（v2 回复退出预生成——级联点火攒批现写，看着父帖写；见 §5.4）。
 *   返回 null 由 router 落模板兜底。
 * - 册内氛围号的名下条目不经此（它们无 FSM，由 AmbientOwnerPublisher 错峰代发）。
 */
export class InventoryContentSource implements ContentSource {
  constructor(private store: NpcStateStore) {}

  render(request: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    if (request.shape !== 'standalone') return Promise.resolve(null); // 回复/引用不走库存
    const mine = this.store.listOwnedStandalone(request.entity.profile.userId);
    const item = pick(mine, rng);
    if (!item) return Promise.resolve(null);
    this.store.consumeInventory(item.id, ctx.simNow);
    return Promise.resolve(this.toRendered(item, ctx));
  }

  private toRendered(item: InventoryItemView, ctx: EngineCtx): RenderedContent {
    const out: RenderedContent = {
      text: item.text,
      source: 'inventory',
      scene: item.topic,
      topic: { scene: item.topic, bindings: {} },
    };
    // 立场翻成池「模式」维度词（attack→挑衅 等），供轨迹/检视器与"这帖在骂人吗"判定沿用同一词汇；neutral 无模式。
    if (item.stance !== 'neutral') out.mode = modeForIntent(item.stance, ctx.tuning);
    return out;
  }
}

function pick<T>(arr: T[], rng: () => number): T | null {
  if (!arr.length) return null;
  return arr[Math.floor(rng() * arr.length)] ?? null;
}
