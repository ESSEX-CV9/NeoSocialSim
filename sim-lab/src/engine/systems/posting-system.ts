import { assembleFrom, bindPoolToTopic, GENRES, pickGenre, pickTopic, selectPool } from '../content';
import { pickMetaSnarkScene } from './topic-system';
import type { LabPost, NpcRuntime } from '../types';
import type { World } from '../world';

/**
 * PostingSystem：发顶层帖（standalone）。按人设 factions/poolAffinities 选 standalone 池组装。
 * 本号发关于自己阵营的帖（正常讨论/吹捧）或灌水水贴，由 poolAffinities 权重决定。
 */
export function composeTopPost(
  world: World,
  npc: NpcRuntime,
  rng: () => number,
  log: (m: string) => void,
): LabPost | null {
  // 话题厌倦到顶：概率发一条元吐槽（"这话题怎么还在刷"）而非普通帖。
  // 不给该帖挂 scene——它是对刷屏的元抱怨，不该再喂自己抱怨的那个话题的热度/厌倦。
  const snarkScene = pickMetaSnarkScene(npc, rng);
  if (snarkScene) {
    const snarkPool = selectPool(world, npc, 'standalone', '元吐槽', rng);
    if (snarkPool) {
      const content = assembleFrom(
        world,
        npc,
        bindPoolToTopic(snarkPool, { scene: snarkScene, bindings: { 话题: snarkScene } }),
        rng,
      );
      if (content) {
        const post = world.addPost({
          authorId: npc.profile.userId,
          text: content.text,
          shape: 'standalone',
          createdAt: world.simTime,
          rootId: '',
          mode: '元吐槽',
          trace: { poolId: content.poolId, grammar: content.grammar },
        });
        post.rootId = post.id;
        npc.lastPostAt = world.simTime;
        log(`📝 ${npc.displayName} 吐槽刷屏：「${post.text}」`);
        return post;
      }
    }
  }

  const pool = selectPool(world, npc, 'standalone', undefined, rng);
  if (!pool) return null;
  // 先定话题（具体聊哪个主体/卖点/黑点）+ 按情绪定体裁；组装时只放行所选体裁的段落。
  const topic = pickTopic(pool, rng);
  const genre = pickGenre(npc, rng);
  const bound = bindPoolToTopic(pool, topic);
  const frags = { ...(bound.fragments ?? {}) };
  for (const g of GENRES) if (g !== genre) frags[`段落-${g}`] = []; // 其余体裁置空→只用所选体裁
  const content = assembleFrom(world, npc, { ...bound, fragments: frags }, rng);
  if (!content) return null;

  const post = world.addPost({
    authorId: npc.profile.userId,
    text: content.text,
    shape: 'standalone',
    createdAt: world.simTime,
    rootId: '',
    ...(content.scene !== undefined ? { scene: content.scene } : {}),
    ...(content.mode !== undefined ? { mode: content.mode } : {}),
    ...(topic ? { topic } : {}),
    trace: { poolId: content.poolId, grammar: content.grammar },
  });
  post.rootId = post.id; // 顶层帖串根 = 自身
  npc.lastPostAt = world.simTime;
  log(`📝 ${npc.displayName} 发帖：「${post.text}」`);
  return post;
}
