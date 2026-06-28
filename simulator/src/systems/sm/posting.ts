import type { Entity } from '../../ecs/types.js';
import type { EngineCtx } from './engine-ctx.js';
import { GENRES, assembleFrom, bindPoolToTopic, pickGenre, pickTopic, selectPool } from './content.js';
import { pickMetaSnarkScene } from './topic.js';
import { commitPost } from './commit.js';

/**
 * 发顶层帖（standalone）：按人设 factions/poolAffinities 选 standalone 池组装、发真站。
 * 忠实移植自 sim-lab `systems/posting-system.ts` 的 composeTopPost——Phase 2 确定性：
 * 元吐槽（话题刷腻时）+ 常规组装（话题×体裁）。LLM 缓冲/half_llm 现场生成留 Phase 5。
 * 返回 true=发了、false=无可用池等跳过。
 */
export async function composeTopPost(entity: Entity, ctx: EngineCtx, rng: () => number): Promise<boolean> {
  const pools = ctx.pools();
  const tuning = ctx.tuning;

  // 元吐槽（确定性，对刷屏的元抱怨，不挂 scene）。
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
      );
      if (content) {
        const r = await commitPost(
          entity,
          { text: content.text, shape: 'standalone', mode: '元吐槽', poolId: content.poolId, grammar: content.grammar, source: 'pool' },
          ctx,
        );
        if (r) {
          entity.flags.lastPostAt = ctx.simNow;
          ctx.log(`📝 ${entity.profile.displayName} 吐槽刷屏：「${content.text}」`);
          return true;
        }
      }
    }
  }

  const pool = selectPool(entity, 'standalone', undefined, rng, pools, tuning);
  if (!pool) return false;

  // 状态机决定话题 + 体裁；确定性组装出文本。
  const topic = pickTopic(pool, rng);
  const genre = pickGenre(entity, rng, tuning);
  const bound = bindPoolToTopic(pool, topic);
  const frags = { ...(bound.fragments ?? {}) };
  for (const g of GENRES) if (g !== genre) frags[`段落-${g}`] = []; // 其余体裁置空→只用所选体裁
  const content = assembleFrom(entity, { ...bound, fragments: frags }, rng, pools, tuning);
  if (!content) return false;

  const r = await commitPost(
    entity,
    {
      text: content.text,
      shape: 'standalone',
      ...(content.scene !== undefined ? { scene: content.scene } : {}),
      ...(content.mode !== undefined ? { mode: content.mode } : {}),
      ...(topic ? { topic } : {}),
      poolId: content.poolId,
      grammar: content.grammar,
      source: 'pool',
    },
    ctx,
  );
  if (!r) return false;
  entity.flags.lastPostAt = ctx.simNow;
  ctx.log(`📝 ${entity.profile.displayName} 发帖：「${content.text}」`);
  return true;
}
