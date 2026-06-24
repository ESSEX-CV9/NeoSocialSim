import type { LoadedPools } from '@socialsim/shared';
import { CAST } from '../fixtures/cast';
import { derivePersona } from './persona';
import { initMood } from './systems/mood-system';
import { seededRng } from './assembler';
import { get } from './tuning';
import { SIM_MS_PER_HOUR } from './util';
import { ContentBuffer } from './content-buffer';
import type { LabPost, NpcRuntime, PendingContent, PostingArchetype } from './types';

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

/** 档位默认粉丝数：在该档位区间内按 handle 确定性取一个（演员表未显式覆盖时用）。 */
function defaultFollowers(archetype: PostingArchetype, handle: string): number {
  const ranges = get<Record<string, [number, number]>>('counts.followerDefaults');
  const [min, max] = ranges[archetype] ?? ranges.regular!;
  const r = seededRng(hashSeed(`${handle}#followers`))();
  return Math.round(min + r * (max - min));
}

/** 内存世界：持有 NPC 运行时态、内存时间线、模拟时钟。引擎对它做 tick。 */
export class World {
  simTime = START_SIM_MS;
  tick = 0;
  readonly pools: LoadedPools;
  readonly npcs: NpcRuntime[];
  readonly posts: LabPost[] = [];
  /** 各场景当前热度（发帖/互动累加、随时间衰减）。注水的话题热度倍率来源。 */
  readonly sceneHeat = new Map<string, number>();
  /** LLM 成品帖消费缓冲池：发帖优先取，取不到落确定性兜底。补水由 refill-system 在 tick 之外异步填。 */
  readonly buffer = new ContentBuffer();
  /** agent 回合请求队列（核心号 userId）：引擎入队意图，驱动层（useEngine/smoke）异步排空跑 agent。 */
  readonly agentTurnQueue: number[] = [];
  /** 半 LLM 内容生成队列：状态机决定动作即入队（先不建帖），驱动层异步取 LLM 文本后调 commit 建帖。 */
  readonly contentQueue: PendingContent[] = [];
  private postSeq = 0;

  constructor(pools: LoadedPools) {
    this.pools = pools;
    this.npcs = CAST.map((c) => {
      const persona = derivePersona(c.profile);
      const npc: NpcRuntime = {
        profile: c.profile,
        displayName: c.displayName,
        archetype: c.archetype,
        followers: c.followers ?? defaultFollowers(c.archetype, c.profile.handle),
        persona,
        mood: initMood(persona),
        relationships: new Map(),
        memory: [],
        sceneSeen: new Map(),
        activity: { state: 'Offline', enteredAt: this.simTime },
        attention: null,
        lastPostAt: Number.NEGATIVE_INFINITY,
        lastBeefEndAt: Number.NEGATIVE_INFINITY,
        seen: new Set(),
        agentBusy: false,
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
    // 出生即定该场景当前热度（在本帖加热前捕获 = 它入场时的环境热度），供注水话题倍率用。
    const birthSceneHeat = p.scene ? (this.sceneHeat.get(p.scene) ?? 0) : 0;
    const post: LabPost = { ...p, id, birthSceneHeat, likedBy: new Set(), replyIds: [] };
    this.posts.push(post);
    if (post.replyToId) {
      const parent = this.postById(post.replyToId);
      parent?.replyIds.push(id);
    }
    // 发帖/回复给所在场景加热度（顶层帖加得多、回复少）。
    if (post.scene) {
      const bump = get<{ postBump: number; replyBump: number }>('sceneHeat');
      this.bumpSceneHeat(post.scene, post.shape === 'standalone' ? bump.postBump : bump.replyBump);
    }
    return post;
  }

  bumpSceneHeat(scene: string, amount: number): void {
    this.sceneHeat.set(scene, (this.sceneHeat.get(scene) ?? 0) + amount);
  }

  /** 场景热度随时间衰减（每 tick 调）。 */
  decaySceneHeat(simMinutes: number): void {
    const dec = get<{ decayPerMin: number }>('sceneHeat').decayPerMin * simMinutes;
    for (const [scene, h] of this.sceneHeat) {
      const next = h - dec;
      if (next <= 0) this.sceneHeat.delete(scene);
      else this.sceneHeat.set(scene, next);
    }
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
