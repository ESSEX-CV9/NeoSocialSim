import { assembleFrom, selectPool } from '../content';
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
  const pool = selectPool(world, npc, 'standalone', undefined, rng);
  if (!pool) return null;
  const content = assembleFrom(world, npc, pool, rng);
  if (!content) return null;

  const post = world.addPost({
    authorId: npc.profile.userId,
    text: content.text,
    shape: 'standalone',
    createdAt: world.simTime,
    rootId: '',
    ...(content.scene !== undefined ? { scene: content.scene } : {}),
    ...(content.mode !== undefined ? { mode: content.mode } : {}),
    trace: { poolId: content.poolId, grammar: content.grammar },
  });
  post.rootId = post.id; // 顶层帖串根 = 自身
  npc.lastPostAt = world.simTime;
  log(`📝 ${npc.displayName} 发帖：「${post.text}」`);
  return post;
}
