import type { LoadedPools } from '@socialsim/shared';
import { CAST } from '../fixtures/cast';
import { derivePersona } from './persona';
import { initMood } from './systems/mood-system';
import { seededRng } from './assembler';
import { SIM_MS_PER_HOUR } from './util';
import type { LabPost, NpcRuntime } from './types';

/** 世界起始模拟时间：落在晚上 19:00（balanced/night 作息此时活跃，便于一开就有动静）。 */
const START_SIM_MS = 19 * SIM_MS_PER_HOUR;

/** 字符串 → 32 位种子（per-NPC RNG 流，复现用）。 */
function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 内存世界：持有 NPC 运行时态、内存时间线、模拟时钟。引擎对它做 tick。 */
export class World {
  simTime = START_SIM_MS;
  tick = 0;
  readonly pools: LoadedPools;
  readonly npcs: NpcRuntime[];
  readonly posts: LabPost[] = [];
  private postSeq = 0;

  constructor(pools: LoadedPools) {
    this.pools = pools;
    this.npcs = CAST.map((c) => {
      const persona = derivePersona(c.profile);
      const npc: NpcRuntime = {
        profile: c.profile,
        displayName: c.displayName,
        persona,
        mood: initMood(persona),
        relationships: new Map(),
        memory: [],
        activity: { state: 'Offline', enteredAt: this.simTime },
        attention: null,
        lastPostAt: Number.NEGATIVE_INFINITY,
        lastBeefEndAt: Number.NEGATIVE_INFINITY,
        seen: new Set(),
      };
      return npc;
    });
  }

  npcById(id: number): NpcRuntime | undefined {
    return this.npcs.find((n) => n.profile.userId === id);
  }

  postById(id: string): LabPost | undefined {
    return this.posts.find((p) => p.id === id);
  }

  /** 新帖入库，返回其 id。 */
  addPost(p: Omit<LabPost, 'id' | 'likedBy' | 'replyIds'>): LabPost {
    const id = `p${++this.postSeq}`;
    const post: LabPost = { ...p, id, likedBy: new Set(), replyIds: [] };
    this.posts.push(post);
    if (post.replyToId) {
      const parent = this.postById(post.replyToId);
      parent?.replyIds.push(id);
    }
    return post;
  }

  /** 最近 limit 条帖子（按时间倒序）。 */
  recentPosts(limit: number): LabPost[] {
    return this.posts.slice(-limit).reverse();
  }

  /** 为某 NPC 本 tick 取一个种子化 RNG（同 handle+tick 可复现）。 */
  rngFor(npc: NpcRuntime): () => number {
    return seededRng(hashSeed(npc.profile.handle) ^ (this.tick * 0x9e3779b1));
  }
}
