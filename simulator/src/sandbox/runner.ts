import type {
  SandboxSnapshotDto,
  SandboxNpcDto,
  SandboxPostDto,
  SandboxStartMode,
} from '@socialsim/shared';
import { TuningService } from '../tuning/tuning-service.js';
import { loadPools } from '../content-pool/pool-loader.js';
import { logger } from '../logger.js';
import { Engine } from './engine.js';
import { World } from './backend.js';
import { setSandboxTuning } from './tuning.js';
import { loadSandboxNpcs, synthesizeReplyTwins } from './loader.js';
import { displayedCounts } from './systems/counts-system.js';
import { SIM_MS_PER_HOUR } from './util.js';
import type { NpcRuntime, SandboxPost } from './types.js';

/** 快照里帖子 / 日志的封顶（最新优先）。 */
const POSTS_CAP = 250;
const LOG_CAP = 200;
const DEFAULT_SPEED = 4; // tick/秒
const MIN_SPEED = 1;
const MAX_SPEED = 120;

/**
 * 沙盒运行器：持 Engine + World + tick 循环（setInterval）。模拟器进程内的「干跑」能力，
 * 由控制通道驱动（编辑器面板），**不连社交站、不碰 world.db**。独立于跟随活动世界的真实主循环。
 *
 * 第一波（纯确定性）：half_llm 的待生成队列即时以确定性兜底兑现（degrade）、pure_llm 入队即解除 busy（空转）；
 * 第二波接 LLMScheduler 后由 llm 泵真正兑现。
 */
export class SandboxRunner {
  private tuning: TuningService;
  private engine: Engine | null = null;
  private world: World | null = null;
  private worldId: string | null = null;
  private startMode: SandboxStartMode = 'fresh';
  private running = false;
  private speed = DEFAULT_SPEED;
  private timer: ReturnType<typeof setInterval> | null = null;
  private logBuf: string[] = [];

  constructor(private dataDir: string) {
    this.tuning = new TuningService(dataDir);
  }

  /** 加载（或重载）一个世界到沙盒：读 tuning / 内容池 / npc-profiles / rivals，建 World+Engine。暂停态。 */
  loadWorld(worldId: string, mode: SandboxStartMode = 'fresh'): void {
    this.pause();
    this.tuning.load(worldId);
    setSandboxTuning(this.tuning);
    const pools = loadPools(this.dataDir, worldId);
    // 沙盒垫片：场景池无对应 reply 形态池时克隆孪生，让回复系统有料可组装（Phase 3.1 正式写后可移除）。
    pools.pools.push(...synthesizeReplyTwins(pools.pools));
    const npcs = loadSandboxNpcs(this.dataDir, worldId, this.tuning);
    const startSimMs = this.tuning.get<number>('sandbox.clock.startSimMs') ?? 19 * SIM_MS_PER_HOUR;
    this.world = new World({ npcs, pools, startSimMs });
    this.engine = new Engine(this.world);
    this.worldId = worldId;
    this.startMode = mode;
    this.logBuf = [];
    logger.info(
      `[sandbox] loaded world ${worldId} (mode=${mode}): ${npcs.length} NPC / ${pools.pools.length} 池`,
    );
    // seed 模式（从世界现有内容播种）待阶段 3.5；当前 fresh = 空世界从零。
  }

  /** 重置：用同一世界 + 同一起始态重新加载（清空内存世界）。 */
  reset(): void {
    if (this.worldId) this.loadWorld(this.worldId, this.startMode);
  }

  run(): void {
    if (!this.engine || this.running) return;
    this.running = true;
    this.startTimer();
  }

  pause(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setSpeed(n: number): void {
    this.speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(n)));
    if (this.running) this.startTimer(); // 以新间隔重启
  }

  /** 同步推进 n 个 tick（单步 / 步进 N，不依赖定时器）。 */
  stepN(n: number): void {
    if (!this.engine) return;
    const count = Math.min(Math.max(Math.round(n), 1), 1000);
    for (let i = 0; i < count; i++) this.tickOnce();
  }

  /** 注入一条挑衅顶层帖（GM 事件注入最小形态）。 */
  inject(): void {
    if (!this.engine) return;
    this.appendLog(this.engine.injectProvocation());
  }

  private startTimer(): void {
    if (this.timer) clearInterval(this.timer);
    const intervalMs = Math.max(1, Math.round(1000 / this.speed));
    this.timer = setInterval(() => this.tickOnce(), intervalMs);
  }

  private tickOnce(): void {
    if (!this.engine || !this.world) return;
    const snap = this.engine.tick();
    this.appendLog(snap.log);
    this.drainQueues();
  }

  /**
   * 第一波兑现：half_llm 待生成内容用确定性兜底立即建帖（degrade）；pure_llm 回合入队即清 busy（空转）。
   * 第二波此处换成走 LLMScheduler 的内容/agent 泵。
   */
  private drainQueues(): void {
    const w = this.world;
    if (!w) return;
    for (const pending of w.contentQueue.splice(0)) {
      try {
        pending.commit(null);
      } catch (err) {
        logger.error('[sandbox] content commit 失败:', err);
      }
    }
    for (const id of w.agentTurnQueue.splice(0)) {
      const npc = w.npcById(id);
      if (npc) npc.agentBusy = false;
    }
  }

  private appendLog(lines: string[]): void {
    if (!lines.length) return;
    this.logBuf.push(...lines);
    if (this.logBuf.length > LOG_CAP) this.logBuf.splice(0, this.logBuf.length - LOG_CAP);
  }

  /** 关闭：停定时器。 */
  dispose(): void {
    this.pause();
  }

  /** 当前世界快照 DTO（运行时 Map/Set 摊平、帖子带注水计数与 trace）。 */
  snapshot(): SandboxSnapshotDto {
    const w = this.world;
    if (!w || !this.engine) {
      return {
        loaded: false,
        worldId: this.worldId,
        startMode: this.startMode,
        running: false,
        speed: this.speed,
        simTime: 0,
        tick: 0,
        npcs: [],
        posts: [],
        log: [],
        bufferLevels: {},
        llmConfigured: false,
      };
    }
    const nameOf = (id: number): string => w.npcById(id)?.displayName ?? `#${id}`;
    return {
      loaded: true,
      worldId: this.worldId,
      startMode: this.startMode,
      running: this.running,
      speed: this.speed,
      simTime: w.simTime,
      tick: w.tick,
      npcs: w.npcs.map((n) => this.npcDto(n)),
      posts: w.recentPosts(POSTS_CAP).map((p) => this.postDto(w, p, nameOf)),
      log: [...this.logBuf],
      bufferLevels: w.buffer.levels(),
      llmConfigured: false,
    };
  }

  private npcDto(n: NpcRuntime): SandboxNpcDto {
    const rels = [...n.relationships.entries()]
      .map(([otherId, e]) => ({ otherId, affinity: round(e.affinity), salience: round2(e.salience) }))
      .sort((a, b) => Math.abs(b.affinity) * (b.salience + 0.1) - Math.abs(a.affinity) * (a.salience + 0.1));
    return {
      userId: n.profile.userId,
      handle: n.profile.handle,
      displayName: n.displayName,
      archetype: n.archetype,
      followers: Math.round(n.followers),
      factions: n.profile.factions,
      alignment: { lawfulness: n.profile.alignment.lawfulness, morality: n.profile.alignment.morality },
      persona: {
        combativeness: round(n.persona.combativeness),
        partisanship: round(n.persona.partisanship),
        chaosSeeking: round(n.persona.chaosSeeking),
        slangDensity: round2(n.persona.slangDensity),
        egoSize: round(n.persona.egoSize),
        insecurity: round(n.persona.insecurity),
        socialNeed: round(n.persona.socialNeed),
        attentionSpan: round(n.persona.attentionSpan),
      },
      mood: {
        energy: round(n.mood.energy),
        valence: round(n.mood.valence),
        volatility: round(n.mood.volatility),
        boredom: round(n.mood.boredom),
        confidence: round(n.mood.confidence),
      },
      activity: {
        state: n.activity.state,
        enteredAt: n.activity.enteredAt,
        ...(n.activity.targetPostId !== undefined ? { targetPostId: n.activity.targetPostId } : {}),
        ...(n.activity.targetUserId !== undefined ? { targetUserId: n.activity.targetUserId } : {}),
      },
      attention: n.attention ? { kind: n.attention.kind, id: n.attention.id } : null,
      relationships: rels,
      memory: n.memory.map((m) => ({
        type: m.type,
        at: m.at,
        ...('from' in m ? { from: m.from } : {}),
        ...('to' in m ? { to: m.to } : {}),
        ...('sentiment' in m ? { sentiment: m.sentiment } : {}),
      })),
      sceneSeen: [...n.sceneSeen.entries()].map(([scene, e]) => ({ scene, count: round2(e.count) })),
      agentBusy: n.agentBusy,
    };
  }

  private postDto(w: World, p: SandboxPost, nameOf: (id: number) => string): SandboxPostDto {
    const counts = displayedCounts(p, w.npcById(p.authorId), w.simTime);
    return {
      id: p.id,
      authorId: p.authorId,
      authorName: nameOf(p.authorId),
      text: p.text,
      shape: p.shape,
      createdAt: p.createdAt,
      ...(p.replyToId !== undefined ? { replyToId: p.replyToId } : {}),
      rootId: p.rootId,
      ...(p.scene !== undefined ? { scene: p.scene } : {}),
      ...(p.mode !== undefined ? { mode: p.mode } : {}),
      ...(p.sentiment !== undefined ? { sentiment: p.sentiment } : {}),
      likeCount: p.likedBy.size,
      replyCount: p.replyIds.length,
      counts,
      ...(p.trace
        ? {
            trace: {
              poolId: p.trace.poolId,
              grammar: p.trace.grammar,
              ...(p.trace.intent !== undefined ? { intent: p.trace.intent } : {}),
              ...(p.trace.source !== undefined ? { source: p.trace.source } : {}),
            },
          }
        : {}),
    };
  }
}

function round(v: number): number {
  return Math.round(v);
}
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
