import type { Entity } from '../ecs/types.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import {
  GENRES,
  assembleFrom,
  bindPoolToTopic,
  modeForIntent,
  pickGenre,
  pickTopic,
  selectPool,
} from '../systems/sm/content.js';
import { pickMetaSnarkScene } from '../systems/sm/topic.js';

/**
 * 模板拼词内容来源（措辞实现之一，零成本兜底）：把原先焊在 posting/reply 里的「选池 → 定话题/体裁 → 组装」
 * 整段搬进来。组装器内部一字不改，行为与重构前一致。
 */
export class PoolContentSource implements ContentSource {
  render(req: ContentRequest, ctx: EngineCtx, rng: () => number): Promise<RenderedContent | null> {
    if (req.shape === 'standalone') return Promise.resolve(this.renderStandalone(req.entity, ctx, rng));
    if (req.shape === 'reply') return Promise.resolve(this.renderReply(req, ctx, rng));
    return Promise.resolve(null); // quote 形态属 Phase 3
  }

  /** 顶层帖：元吐槽（话题刷腻时）+ 常规组装（话题 × 体裁）。 */
  private renderStandalone(entity: Entity, ctx: EngineCtx, rng: () => number): RenderedContent | null {
    const pools = ctx.pools();
    const tuning = ctx.tuning;

    const snarkScene = pickMetaSnarkScene(entity, rng, tuning);
    if (snarkScene) {
      const snarkPool = selectPool(entity, 'standalone', '元吐槽', rng, pools, tuning);
      if (snarkPool) {
        const content = assembleFrom(
          entity,
          bindPoolToTopic(snarkPool, { scene: snarkScene, bindings: { 话题: snarkScene } }),
          rng,
          pools,
          tuning,
          { topic: snarkScene, runtime: ctx.runtime, simNow: ctx.simNow },
        );
        if (content) {
          return { text: content.text, source: 'pool', mode: '元吐槽', poolId: content.poolId, grammar: content.grammar };
        }
      }
    }

    const pool = selectPool(entity, 'standalone', undefined, rng, pools, tuning);
    if (!pool) return null;
    const topic = pickTopic(pool, rng);
    const genre = pickGenre(entity, rng, tuning);
    const bound = bindPoolToTopic(pool, topic);
    const frags = { ...(bound.fragments ?? {}) };
    for (const g of GENRES) if (g !== genre) frags[`段落-${g}`] = []; // 其余体裁置空→只用所选体裁
    const content = assembleFrom(entity, { ...bound, fragments: frags }, rng, pools, tuning,
      { topic: topic?.scene, runtime: ctx.runtime, simNow: ctx.simNow });
    if (!content) return null;
    const out: RenderedContent = { text: content.text, source: 'pool', poolId: content.poolId, grammar: content.grammar };
    if (content.scene !== undefined) out.scene = content.scene;
    if (content.mode !== undefined) out.mode = content.mode;
    if (topic) out.topic = topic;
    return out;
  }

  /** 回复：立场层给定 intent + 已解析话题 → 按 模式 选 reply 池组装。 */
  private renderReply(req: ContentRequest, ctx: EngineCtx, rng: () => number): RenderedContent | null {
    const pools = ctx.pools();
    const tuning = ctx.tuning;
    const intent = req.intent ?? 'earnest';
    const mode = modeForIntent(intent, tuning);
    const pool = selectPool(req.entity, 'reply', mode, rng, pools, tuning);
    if (!pool) return null;
    const content = assembleFrom(req.entity, bindPoolToTopic(pool, req.topic), rng, pools, tuning,
      { topic: req.topic?.scene ?? req.parentPost?.scene, runtime: ctx.runtime, simNow: ctx.simNow });
    if (!content) return null;
    const replyScene = req.topic?.scene ?? req.parentPost?.scene ?? content.scene;
    const out: RenderedContent = { text: content.text, source: 'pool', poolId: content.poolId, grammar: content.grammar };
    if (replyScene !== undefined) out.scene = replyScene;
    if (content.mode !== undefined) out.mode = content.mode;
    if (req.topic) out.topic = req.topic;
    return out;
  }
}
