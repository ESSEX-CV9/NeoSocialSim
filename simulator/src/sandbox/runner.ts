import type {
  SandboxSnapshotDto,
  SandboxNpcDto,
  SandboxPostDto,
  SandboxStartMode,
  SandboxAgentRunDto,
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
import { SandboxLlm } from './llm-service.js';
import { PersonaPromptService } from './persona-prompt.js';
import { buildContentRequest, buildSnapshot, applyAgentTurn } from './agent-bridge.js';
import { refillTick } from './systems/refill-system.js';
import type { AgentRunResult } from './agent-protocol.js';
import type { NpcRuntime, SandboxPost } from './types.js';

/** 快照里帖子 / 日志的封顶（最新优先）。 */
const POSTS_CAP = 250;
const LOG_CAP = 200;
const AGENT_RUN_CAP = 30;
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
  /** 进程级 LLM 服务（持 provider + scheduler + config）。换世界不重建，只重绑 persona。 */
  private llm: SandboxLlm;
  /** LLM master 开关（运行时态）：实际启用 = configured × llmOn。loadWorld 时从 tuning enabled 取初值。 */
  private llmOn = false;
  /** 世界代次：每次 loadWorld/reset 自增，在途 LLM 任务回来若代次不符即丢弃（防写已弃世界）。 */
  private generation = 0;
  private lastRefillTick = 0;
  /** 最近若干次 pure_llm agent 运行（最新在前，封顶）。 */
  private agentRuns: SandboxAgentRunDto[] = [];

  constructor(private dataDir: string) {
    this.tuning = new TuningService(dataDir);
    this.llm = new SandboxLlm(dataDir);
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
    this.agentRuns = [];
    this.lastRefillTick = 0;
    this.generation++; // 在途旧世界 LLM 任务回来即作废
    // LLM：重绑该世界的人设话术服务；master 开关取该世界 tuning 的 enabled 初值。
    this.llm.bindPersona(new PersonaPromptService(this.dataDir, worldId));
    this.llmOn = this.tuning.get<boolean>('sandbox.llm.enabled') ?? false;
    logger.info(
      `[sandbox] loaded world ${worldId} (mode=${mode}): ${npcs.length} NPC / ${pools.pools.length} 池` +
        `；LLM ${this.llm.configured ? (this.llmOn ? '启用' : '就绪未开') : '未配置'}`,
    );
    // seed 模式（从世界现有内容播种）待阶段 3.5；当前 fresh = 空世界从零。
  }

  /** LLM 实际启用 = 配置就绪 × master 开关。三泵据此决定走 LLM 还是 degrade。 */
  private llmActive(): boolean {
    return this.llm.configured && this.llmOn;
  }

  /** 运行时切 LLM master 开关（控制通道 / smoke 用）。关时所有 LLM 路径 degrade 到确定性兜底。 */
  setLlmEnabled(on: boolean): void {
    this.llmOn = on;
  }

  /** 重读 LLM 配置 + 重建 provider（编辑器 LLM Config 面板存盘后触发，无需重启模拟器）。 */
  reloadLlm(): void {
    this.llm.reload();
  }

  /** LLM 调度器是否空闲（无排队、无在跑）——smoke 等待在途任务排空用。 */
  llmIdle(): boolean {
    const s = this.llm.schedulerStatus();
    return s.queued === 0 && s.running === 0;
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
    this.pumpContent();
    this.pumpAgents();
    this.pumpRefill();
  }

  /**
   * half_llm 内容泵：状态机已入队待生成内容（contentQueue）。LLM 启用→经 scheduler 现场单生成，文本回来再 commit 建帖；
   * 关闭/无配置→立即 commit(null) 走确定性兜底（degrade）。在途任务回来若世界已换/重置则丢弃。
   */
  private pumpContent(): void {
    const w = this.world;
    if (!w) return;
    const gen = this.generation;
    for (const pending of w.contentQueue.splice(0)) {
      if (!this.llmActive()) {
        this.safeCommit(pending.commit, null);
        continue;
      }
      const req = buildContentRequest(w, pending.npcId, pending.spec);
      if (!req) {
        this.safeCommit(pending.commit, null);
        continue;
      }
      void this.llm
        .generateContent(req)
        .then((text) => {
          if (this.generation === gen && this.world === w) this.safeCommit(pending.commit, text);
        })
        .catch(() => {
          if (this.generation === gen && this.world === w) this.safeCommit(pending.commit, null); // 调度过期等 → 兜底
        });
    }
  }

  /**
   * pure_llm agent 泵：状态机按节律入队 agent 回合（agentTurnQueue）。LLM 启用→经 scheduler 跑 agentic 循环、应用写动作；
   * 关闭/无配置→仅解除 busy（空转）。回合记录入 agentRuns 供面板查看；在途回来若世界已换则丢弃。
   */
  private pumpAgents(): void {
    const w = this.world;
    if (!w) return;
    const gen = this.generation;
    for (const id of w.agentTurnQueue.splice(0)) {
      const npc = w.npcById(id);
      if (!npc) continue;
      if (!this.llmActive()) {
        npc.agentBusy = false;
        continue;
      }
      const snap = buildSnapshot(w, id);
      if (!snap) {
        npc.agentBusy = false;
        continue;
      }
      void this.llm
        .runAgent(snap)
        .then((res) => {
          if (this.generation !== gen || this.world !== w) return;
          const applied = res.ok ? applyAgentTurn(w, id, res.actions) : 0;
          if (!res.ok) npc.agentBusy = false; // 成功路径 applyAgentTurn 已解除 busy
          this.recordAgentRun(npc, res, applied);
        })
        .catch(() => {
          if (this.generation === gen && this.world === w) npc.agentBusy = false;
        });
    }
  }

  /** 补水泵：按 refillEveryTicks 节律在后台补 LLM 成品帖缓冲（与发帖解耦）。LLM 关闭时不跑。 */
  private pumpRefill(): void {
    const w = this.world;
    if (!w || !this.llmActive()) return;
    const interval = this.tuning.get<number>('sandbox.llm.refillEveryTicks') ?? 30;
    if (w.tick - this.lastRefillTick < interval) return;
    this.lastRefillTick = w.tick;
    const gen = this.generation;
    void refillTick(w, this.llm, (m) => {
      if (this.generation === gen && this.world === w) this.appendLog([m]);
    }).catch((err) => logger.warn('[sandbox] 补水失败:', err));
  }

  private safeCommit(commit: (text: string | null) => void, text: string | null): void {
    try {
      commit(text);
    } catch (err) {
      logger.error('[sandbox] content commit 失败:', err);
    }
  }

  private recordAgentRun(npc: NpcRuntime, res: AgentRunResult, applied: number): void {
    const run: SandboxAgentRunDto = {
      handle: npc.profile.handle,
      displayName: npc.displayName,
      at: this.world?.simTime ?? 0,
      ok: res.ok,
      steps: res.steps,
      actionsApplied: applied,
      source: 'sandbox',
      ...(res.error !== undefined ? { error: res.error } : {}),
      ...(res.tokens !== undefined ? { tokens: res.tokens } : {}),
    };
    this.agentRuns.unshift(run);
    if (this.agentRuns.length > AGENT_RUN_CAP) this.agentRuns.length = AGENT_RUN_CAP;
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
        llmConfigured: this.llm.configured,
        llmEnabled: false,
        agentRuns: [],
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
      llmConfigured: this.llm.configured,
      llmEnabled: this.llmActive(),
      agentRuns: [...this.agentRuns],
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
