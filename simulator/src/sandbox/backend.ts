import type { LoadedPools } from '@socialsim/shared';
import { seededRng } from '../content-pool/assembler.js';
import { get } from './tuning.js';
import { hashSeed } from './util.js';
import { ContentBuffer } from './content-buffer.js';
import type { SandboxPost, NpcRuntime, PendingContent } from './types.js';

/**
 * 沙盒世界后端接口（接缝）：状态机引擎与各 system 经此读写世界态。
 * 当前唯一实现是内存版 `World`（沙盒/干跑模式）；将来真实模式可另写一个接 HTTP API + npc-state.db
 * 的实现，引擎/系统不变。v1 系统签名仍用具体 `World`，本接口作契约/文档。
 */
export interface SandboxBackend {
  simTime: number;
  tick: number;
  readonly pools: LoadedPools;
  readonly npcs: NpcRuntime[];
  readonly posts: SandboxPost[];
  readonly buffer: ContentBuffer;
  readonly agentTurnQueue: number[];
  readonly contentQueue: PendingContent[];
  npcById(id: number): NpcRuntime | undefined;
  postById(id: string): SandboxPost | undefined;
  addPost(p: Omit<SandboxPost, 'id' | 'likedBy' | 'replyIds'>): SandboxPost;
  bumpSceneHeat(scene: string, amount: number): void;
  decaySceneHeat(simMinutes: number): void;
  recentPosts(limit: number): SandboxPost[];
  rngFor(npc: NpcRuntime): () => number;
}

/** 内存世界：持有 NPC 运行时态、内存时间线、模拟时钟。引擎对它做 tick。移植自 sim-lab/src/engine/world.ts。 */
export class World implements SandboxBackend {
  simTime: number;
  tick = 0;
  readonly pools: LoadedPools;
  readonly npcs: NpcRuntime[];
  readonly posts: SandboxPost[] = [];
  /** 各场景当前热度（发帖/互动累加、随时间衰减）。注水的话题热度倍率来源。 */
  readonly sceneHeat = new Map<string, number>();
  /** LLM 成品帖消费缓冲池：发帖优先取，取不到落确定性兜底。补水由 refill-system 在 tick 之外异步填。 */
  readonly buffer = new ContentBuffer();
  /** agent 回合请求队列（核心号 userId）：引擎入队意图，runner 异步排空跑 agent。 */
  readonly agentTurnQueue: number[] = [];
  /** 半 LLM 内容生成队列：状态机决定动作即入队（先不建帖），runner 异步取 LLM 文本后调 commit 建帖。 */
  readonly contentQueue: PendingContent[] = [];
  private postSeq = 0;

  /** npcs 由 loader 按 npc-profiles.json 构建（不再写死 cast）；startSimMs 为世界起始模拟时间。 */
  constructor(opts: { npcs: NpcRuntime[]; pools: LoadedPools; startSimMs: number }) {
    this.pools = opts.pools;
    this.npcs = opts.npcs;
    this.simTime = opts.startSimMs;
  }

  npcById(id: number): NpcRuntime | undefined {
    return this.npcs.find((n) => n.profile.userId === id);
  }

  postById(id: string): SandboxPost | undefined {
    return this.posts.find((p) => p.id === id);
  }

  /** 新帖入库，返回该帖。 */
  addPost(p: Omit<SandboxPost, 'id' | 'likedBy' | 'replyIds'>): SandboxPost {
    const id = `p${++this.postSeq}`;
    // 出生即定该场景当前热度（在本帖加热前捕获 = 它入场时的环境热度），供注水话题倍率用。
    const birthSceneHeat = p.scene ? (this.sceneHeat.get(p.scene) ?? 0) : 0;
    const post: SandboxPost = { ...p, id, birthSceneHeat, likedBy: new Set(), replyIds: [] };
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
  recentPosts(limit: number): SandboxPost[] {
    return this.posts.slice(-limit).reverse();
  }

  /** 为某 NPC 本 tick 取一个种子化 RNG（同 handle+tick 可复现）。 */
  rngFor(npc: NpcRuntime): () => number {
    return seededRng(hashSeed(npc.profile.handle) ^ (this.tick * 0x9e3779b1));
  }
}
