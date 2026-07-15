import http from 'node:http';
import { watch, existsSync, readFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { ApiClient } from './api-client.js';
import { EntityRegistry } from './ecs/entity-registry.js';
import { StateMachineSystem } from './systems/state-machine-system.js';
import { WorldRuntime } from './systems/sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS, type FactionRivals } from './systems/sm/faction-rivals.js';
import { TraceSink } from './trace/trace-sink.js';
import { NpcStateStore } from './state/npc-state-store.js';
import { readLifelineBaseline } from './state/lifeline-baseline.js';
import { TuningService } from './tuning/tuning-service.js';
import { loadPools } from './content-pool/pool-loader.js';
import { startControlServer } from './control/control-server.js';
import { describeAgentPrompts } from './prompt/agent-prompt-schema.js';
import { LlmRegistry, type LlmRegistryHooks, type LlmResolver } from './llm/registry.js';
import { UsageStore } from './llm/usage-store.js';
import { LLMScheduler } from './llm/scheduler.js';
import { LLM_ROLES, type LlmWorldPolicy } from '@socialsim/shared';
import { PoolContentSource } from './content-source/pool-content-source.js';
import { LlmContentSource } from './content-source/llm-content-source.js';
import { InventoryContentSource } from './content-source/inventory-content-source.js';
import { ContentRouter } from './content-source/router.js';
import { StatusWritebackQueue } from './systems/status-writeback-queue.js';
import { InventoryRefill } from './systems/inventory-refill.js';
import { PackagePublisher } from './systems/package-publisher.js';
import { AmbientOwnerPublisher } from './systems/ambient-owner-publisher.js';
import { AmbientChatter } from './systems/ambient-chatter.js';
import { CascadeScheduler } from './systems/cascade-scheduler.js';
import { CountsWriteback } from './systems/counts-writeback.js';
import { ScheduledPublisher } from './systems/scheduled-publisher.js';
import { seedSyntheticFollowers } from './systems/followers.js';
import { loadFollowingState, syncDeclaredFollows, seedInitialRelations } from './systems/sm/follow.js';
import { TopicRegistry } from './systems/sm/topic-registry.js';
import { AmbientRoster } from './ambient/ambient-roster.js';
import { LifeRunner } from './systems/life-runner.js';
import { StoryRunner } from './systems/story-runner.js';
import { TopicLifecycle } from './systems/topic-lifecycle.js';
import { GmDirector } from './systems/gm-director.js';
import { HistoryBackfill } from './systems/history-backfill.js';
import { AuraWatcher } from './systems/aura-watcher.js';
import { DmRoundRunner } from './systems/dm-round.js';
import { DmInbox } from './systems/dm-inbox.js';
import { RpRoundRunner } from './systems/rp-round.js';
import { ReplyBatchRunner } from './systems/reply-batch-runner.js';
import { buildPersonaPrompt, describePersonaDims, readCharacterProfile } from './prompt/persona-prompt.js';
import { assembleLiveContext, renderLifeLines, type PromptLiveContext } from './prompt/live-context.js';
import { runRpGeneration } from './agents/rp.js';
import type { HistoryCommitRequest, HistoryCommitResponse, HistoryDraftRequest, HistoryDraftResponse, LifeLineEntry, LoadedPools, NpcProfile, NpcVariableLogResponse, NpcVariableSetRequest, NpcVariableSetResponse, NpcVariableValue, NpcVariablesResponse, PromptPreviewRequest, PromptPreviewResponse, PromptRunResponse, StatusPreviewRequest, StatusPreviewResponse, StoryRunRequest, StoryRunResponse } from '@socialsim/shared';
import { TRAIT_NAMES } from '@socialsim/shared';
import { derivePersona } from './ecs/derive-npc.js';
import { runStatusManage } from './agents/status.js';
import { applyParamOps } from './prompt/up-bridge.js';
import { req } from './systems/sm/util.js';
import type { System, Entity, TickContext, SimulatorConfig, DrivenAccount } from './ecs/types.js';
import { setWorldCalendar } from './prompt/world-calendar.js';
import type { SimulatorHeartbeat } from '@socialsim/shared';
import { logger } from './logger.js';

/** 内容池子目录名：fs watch 只关心这些目录下的 .json 改动（避开 world.db-wal 等高频写）。 */
const POOL_DIRS = ['components', 'grammars', 'pools', 'scene-pools', 'topic-pools'];

interface WorldClock {
  anchorSimMs: number;
  anchorRealMs: number;
  scale: number;
  paused: boolean;
}

interface WorldSession {
  worldId: string;
  registry: EntityRegistry;
  systems: System[];
}

/**
 * 模拟器编排器：不持有任何特定世界数据，跟随服务端当前活动世界运转。
 * 每个 tick：查活动世界 → 世界变了则 flush 旧、登录新世界 npc、重建系统 → 在世界模拟时间下驱动账号。
 */
export class Simulator {
  private api: ApiClient;
  private traceSink: TraceSink;
  private tuning: TuningService;
  private npcState: NpcStateStore;
  private loadedPools: LoadedPools | null = null;
  private session: WorldSession | null = null;
  /** 当前世界的氛围人口册（随会话重建；控制口人口册面板的数据源与单写者）。 */
  private ambientRoster: AmbientRoster | null = null;
  private clock: WorldClock | null = null;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 「无活动世界」提示去重：只在状态变化时提示一次，避免每 tick 刷屏。 */
  private noWorldWarned = false;
  private tickNumber = 0;
  private lastFlushedWorldId: string | null = null;
  private lastFlushAt: number | null = null;
  private controlServer: http.Server | null = null;
  private poolWatchers: FSWatcher[] = [];
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** 大模型接入层：data/llm-config.json 的注册表（多提供商 + 按调用环节解析模型；无配置/全不可解析为 null），全局共享一个限流调度器。 */
  private llm: LlmRegistry | null = null;
  /**
   * 稳定解析门面：各系统持有它而非注册表本身——配置热重载重建注册表时，系统手里的引用不变
   * （设计 m5-llm-provider-config.md §4）。
   */
  private readonly llmFacade: LlmResolver = {
    resolve: (role) => this.llm?.resolve(role) ?? null,
    media: () => this.llm?.media() ?? { captionEnabled: false, directVision: false },
  };
  private llmWatcher: FSWatcher | null = null;
  private llmReloadTimer: ReturnType<typeof setTimeout> | null = null;
  private globalVarsWatcher: FSWatcher | null = null;
  private varsReloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** LLM 用量账本（实例级 data/llm-usage.db；注册表包裹层每次成功调用回报一行）。 */
  private usageStore!: UsageStore;
  /** 热重载后 LLM 可用性翻转（无→有或有→无）时置位，下个 tick 重建世界会话（子系统的有无随之切换）。 */
  private llmAvailabilityFlipped = false;
  /** 活动世界的 LLM 策略覆盖（llm-policy.json；随世界切换重载，档位/环节/开关逐项盖过实例级）。 */
  private llmPolicy: LlmWorldPolicy = {};
  private readonly llmScheduler = new LLMScheduler();
  /** 生活线推演节奏器（随世界会话重建；控制口手动触发用）。 */
  private lifeRunner: LifeRunner | null = null;
  /** 剧情推演运行器（随世界会话重建；编辑器手动触发 + 自动导演唤醒两条路）。 */
  private storyRunner: StoryRunner | null = null;
  /** 自动导演唤醒控制器（随世界会话重建；控制口 /gm/status 从它读状态）。 */
  private gmDirector: GmDirector | null = null;
  /** 铺历史（清单 #30，随世界会话重建；控制口 /history/* 从它生成草稿/入库）。 */
  private historyBackfill: HistoryBackfill | null = null;

  constructor(private config: SimulatorConfig) {
    this.api = new ApiClient({ baseUrl: config.apiBaseUrl });
    this.traceSink = new TraceSink(config.dataDir, config.traceSinkUrl);
    this.tuning = new TuningService(config.dataDir);
    this.npcState = new NpcStateStore(config.dataDir, this.tuning);
    this.usageStore = new UsageStore(config.dataDir);
    const reg = LlmRegistry.load(LlmRegistry.configPath(config.dataDir), undefined, this.llmHooks());
    if (reg?.anyResolvable()) {
      this.llm = reg;
      logger.info(`LLM 接入层就绪：${LLM_ROLES.map((r) => reg.describe(r.id)).join('；')}`);
    } else {
      logger.info('LLM 接入层：未配置 data/llm-config.json 或无 key，纯大模型账号回落模板/不发帖');
    }
    this.watchLlmConfig();
    this.watchGlobalVariables();
  }

  /**
   * 注册表钩子（记账 + 预算数据源）：每次重建注册表都传同一套，账本跨重建常驻。
   * 预算触发/恢复都在注册表 resolve 层逐次判断（过 0 点缓存自动失效即恢复），
   * 不动 this.llm 也不重建会话——各系统本就每次经门面取模型、取不到自会走降级。
   */
  private llmHooks(): LlmRegistryHooks {
    return {
      usage: this.usageStore,
      priceTable: LlmRegistry.loadPriceTable(),
      onUsage: (e) => {
        this.usageStore.record({ ...e, at: Date.now(), worldId: this.session?.worldId ?? null });
      },
    };
  }

  /**
   * 监听 data/llm-config.json（照池子 watcher 先例，防抖合并连续写入）：面板保存即热载，不必重启。
   * 监听所在目录而非文件本身（编辑器可能以「写临时文件+替换」落盘，直接盯文件会在替换后失效）。
   */
  private watchLlmConfig(): void {
    const cfgPath = LlmRegistry.configPath(this.config.dataDir);
    const dir = path.dirname(cfgPath);
    if (!existsSync(dir)) return;
    try {
      this.llmWatcher = watch(dir, (_event, filename) => {
        if (filename?.toString() !== path.basename(cfgPath)) return;
        if (this.llmReloadTimer) clearTimeout(this.llmReloadTimer);
        this.llmReloadTimer = setTimeout(() => this.reloadLlm(), 400);
      });
    } catch (err) {
      logger.warn('监视 llm-config.json 失败（改配置需重启生效）:', err);
    }
  }

  /** 监听全局出厂卡目录（世界层与角色层的变量文件由 watchPools 的世界递归 watcher 顺带覆盖）。 */
  private watchGlobalVariables(): void {
    const dir = path.join(this.config.dataDir, 'global-config', 'variables');
    if (!existsSync(dir)) return;
    try {
      this.globalVarsWatcher = watch(dir, (_event, filename) => {
        if (!filename?.toString().endsWith('.json')) return;
        this.scheduleVarsReload();
      });
    } catch (err) {
      logger.warn('监视全局变量面板目录失败（改出厂卡需重启生效）:', err);
    }
  }

  /** 防抖：变量文件多次写入合并为一次重载（与 llm-config 同一节奏）。 */
  private scheduleVarsReload(): void {
    if (this.varsReloadTimer) clearTimeout(this.varsReloadTimer);
    this.varsReloadTimer = setTimeout(() => {
      this.varsReloadTimer = null;
      this.reloadVariables();
    }, 400);
  }

  /**
   * 变量面板热载（docs/m5-variable-cards.md §七）：重建三层卡与视图缓存，随后对在跑实体做值调和——
   * 新卡补初始值由 tickParams 缺省补齐天然覆盖；被删卡的值保留闲置（读取忽略）；
   * 数值卡范围收紧则现值夹回并记一条 hand='definition' 流水。
   */
  private reloadVariables(): void {
    this.tuning.vars().invalidate();
    logger.info('变量面板热重载：三层卡与视图缓存已重建');
    if (!this.session) return;
    const entities = this.session.registry.getAll();
    const simNow = this.simNow();
    let touched = false;
    for (const e of entities) {
      const view = this.tuning.viewFor(e.profile.handle);
      for (const card of view.runtime()) {
        if (card.kind === 'enum') continue;
        const v = e.mood[card.key];
        if (typeof v !== 'number') continue;
        const [lo, hi] = card.range;
        if (v >= lo && v <= hi) continue;
        const clamped = Math.min(hi, Math.max(lo, v));
        e.mood[card.key] = clamped;
        e.varLog.push({ atSim: simNow, hand: 'definition', key: card.key, before: v, after: clamped, note: '定义变更：范围收紧夹回' });
        touched = true;
      }
    }
    if (touched) this.npcState.flush(entities, simNow, true);
  }

  /** 重建注册表（叠加当前世界策略）：各系统经门面立即用上新模型；可用性翻转（无↔有）则下个 tick 重建世界会话。 */
  private reloadLlm(): void {
    const had = this.llm !== null;
    const reg = LlmRegistry.load(LlmRegistry.configPath(this.config.dataDir), this.llmPolicy, this.llmHooks());
    this.llm = reg?.anyResolvable() ? reg : null;
    const has = this.llm !== null;
    if (this.llm) {
      logger.info(`LLM 配置热重载：${LLM_ROLES.map((r) => this.llm!.describe(r.id)).join('；')}`);
    } else {
      logger.info('LLM 配置热重载：无可用模型，纯大模型账号回落模板/不发帖');
    }
    if (had !== has && this.session) {
      this.llmAvailabilityFlipped = true;
      logger.info('LLM 可用性翻转，将在下个 tick 重建世界会话');
    }
  }

  /** 加载某世界的 LLM 策略覆盖并重建注册表（会话建立与 llm-policy.json 变更时调用）。 */
  private reloadLlmPolicy(worldId: string): void {
    this.llmPolicy = LlmRegistry.loadPolicy(this.config.dataDir, worldId);
    const n = Object.keys(this.llmPolicy).length;
    if (n) logger.info(`世界 ${worldId} 的 LLM 策略覆盖生效（${Object.keys(this.llmPolicy).join('/')}）`);
    this.reloadLlm();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    logger.info(`Simulator starting (API ${this.config.apiBaseUrl}, tick ${this.config.tickIntervalMs}ms) — following active world`);
    // 本地控制接口：供编辑器后端代理预览等请求（见 control-server.ts）。
    this.controlServer = startControlServer(this.config.controlPort, {
      boundWorldId: () => this.session?.worldId ?? null,
      getPools: () => this.loadedPools,
      exprVarDefault: () => this.tuning.get<number>('pools.exprVarDefault') ?? 0.5,
      optionalProb: () => this.tuning.get<number>('pools.optionalProb') ?? 0.5,
      previewPrompt: (req) => this.previewPrompt(req),
      runPrompt: (req) => this.runPrompt(req),
      previewStatus: (req) => this.previewStatusHandler(req),
      runLifeline: (req) => this.runLifelineHandler(req),
      runStory: (req) => this.runStoryHandler(req),
      draftHistory: (req) => this.draftHistoryHandler(req),
      commitHistory: (req) => this.commitHistoryHandler(req),
      gmStatus: () => (this.gmDirector ? this.gmDirector.status() : { error: '世界会话未就绪' }),
      editLifeline: (req) => this.editLifelineHandler(req),
      listInventory: (req) => this.npcState.listInventory(req),
      reviveInventory: (req) => ({ ok: this.npcState.reviveInventory(req.id) }),
      getNpcVars: (req) => this.npcVarsHandler(req),
      setNpcVar: (req) => this.setNpcVarHandler(req),
      getVarLog: (req) => this.varLogHandler(req),
      agentPromptsSchema: () => describeAgentPrompts(),
      listAmbient: () => ({ entries: this.ambientRoster?.list() ?? [] }),
      updateAmbient: (req) => (this.ambientRoster ? this.ambientRoster.updateEntry(req) : { ok: false, error: '世界会话未就绪' }),
      syncAmbientAnchors: async () =>
        this.ambientRoster ? this.ambientRoster.syncAnchors() : { ok: false, created: 0, updated: 0, error: '世界会话未就绪' },
      premintAmbient: async (req) =>
        this.ambientRoster ? this.ambientRoster.premint(req) : { ok: false, created: 0, remaining: 0, error: '世界会话未就绪' },
    });
    this.scheduleNext();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.unwatchPools();
    if (this.llmWatcher) {
      this.llmWatcher.close();
      this.llmWatcher = null;
    }
    if (this.llmReloadTimer) {
      clearTimeout(this.llmReloadTimer);
      this.llmReloadTimer = null;
    }
    if (this.globalVarsWatcher) {
      this.globalVarsWatcher.close();
      this.globalVarsWatcher = null;
    }
    if (this.varsReloadTimer) {
      clearTimeout(this.varsReloadTimer);
      this.varsReloadTimer = null;
    }
    if (this.controlServer) {
      this.controlServer.close();
      this.controlServer = null;
    }
    if (this.session) this.flush(this.session);
    this.npcState.close();
    this.traceSink.close();
  }

  private scheduleNext(): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.loop(), this.config.tickIntervalMs);
  }

  /** 世界模拟时间：以最近一次活动世界轮询为锚点，按流速本地推算；暂停则冻结。 */
  private simNow(): number {
    if (!this.clock) return Date.now();
    if (this.clock.paused) return this.clock.anchorSimMs;
    return this.clock.anchorSimMs + (Date.now() - this.clock.anchorRealMs) * this.clock.scale;
  }

  private async loop(): Promise<void> {
    if (!this.running) return;
    try {
      const active = await this.api.getActiveWorld();
      if (!active) {
        // 全新装机常态：还没建/激活世界。每 tick 都刷会淹没日志——只在状态变化时提示一次。
        if (!this.noWorldWarned) {
          logger.warn('No active world yet — waiting. Create/activate a world in the editor (or start the backend if it is down).');
          this.noWorldWarned = true;
        }
        return;
      }
      this.noWorldWarned = false;

      this.clock = {
        anchorSimMs: active.meta.clock.simTimeMs,
        anchorRealMs: Date.now(),
        scale: active.meta.clock.scale,
        paused: active.meta.clock.paused,
      };
      // 世界历法（换皮式显示）随活动世界元数据每轮刷新：提示词侧日期格式化/解析从 singleton 取。
      setWorldCalendar(active.meta.calendar);

      if (!this.session || this.session.worldId !== active.meta.id) {
        await this.switchWorld(active.meta.id);
      } else if (this.llmAvailabilityFlipped) {
        // LLM 可用性翻转（热重载无↔有）：重建会话让 LLM 侧子系统随之建立/拆除
        this.llmAvailabilityFlipped = false;
        await this.switchWorld(active.meta.id);
      }

      if (this.session && this.session.registry.count() > 0 && !this.clock.paused) {
        this.tickNumber++;
        const ctx: TickContext = {
          simTime: this.simNow(),
          tickNumber: this.tickNumber,
          deltaMs: this.config.tickIntervalMs,
        };
        const entities = this.session.registry.getAll();
        for (const system of this.session.systems) {
          try {
            await system.update(entities, ctx);
          } catch (err) {
            logger.error(`System ${system.name} error:`, err);
          }
        }
        // 每 tick 防抖提交 NPC 内态（mood/关系/记忆…）到 npc-state.db。
        this.npcState.flush(entities, ctx.simTime);
      }
    } catch (err) {
      logger.error('Loop error:', err);
    } finally {
      this.reportStatus();
      this.scheduleNext();
    }
  }

  /** 每 loop 上报一次心跳；服务端按新鲜度判 running，编辑器控制台展示。 */
  private reportStatus(): void {
    const hb: SimulatorHeartbeat = {
      boundWorldId: this.session?.worldId ?? null,
      accountCount: this.session?.registry.count() ?? 0,
      tickNumber: this.tickNumber,
      lastFlushedWorldId: this.lastFlushedWorldId,
      lastFlushAt: this.lastFlushAt,
    };
    void this.api.reportSimulatorStatus(hb);
  }

  /** 切到新活动世界：flush 旧世界、加载新世界被驱动账号（= 有 npc 档案者）、重建系统。 */
  private async switchWorld(worldId: string): Promise<void> {
    if (this.session) {
      logger.info(`Active world changed ${this.session.worldId} -> ${worldId}; flushing old world`);
      this.flush(this.session);
      this.session = null;
    } else {
      logger.info(`Binding to active world ${worldId}`);
    }

    this.traceSink.setWorld(worldId);
    this.npcState.setWorld(worldId);
    // 直读世界文件夹的配置：全局 defaults + 世界级 tuning.json override（见 docs/m5-x-phase1-baseline.md）。
    this.tuning.load(worldId);
    // 世界级 LLM 策略覆盖（llm-policy.json）：先于系统构建生效，系统经门面解析即按新世界策略。
    this.reloadLlmPolicy(worldId);
    // 直读并合并三类内容池来源（全局原子 + 世界场景 + 话题），供 PostingSystem 组装发帖。
    const pools = loadPools(this.config.dataDir, worldId);
    this.loadedPools = pools;
    logger.info(
      `Content pools loaded for world ${worldId}: ` +
        `${Object.keys(pools.components).length} 组件类型 / ` +
        `${Object.keys(pools.grammars).length} 语法 / ${pools.pools.length} 池`,
    );
    // 监视世界的池子文件，编辑器改完保存即热重载，下次发帖用新定义、不重启。
    this.watchPools(worldId);

    const registry = new EntityRegistry();
    let profiles: Awaited<ReturnType<ApiClient['getNpcProfiles']>>['profiles'] = [];
    try {
      profiles = (await this.api.getNpcProfiles(this.config.adminToken)).profiles;
    } catch (err) {
      logger.error('Failed to load npc-profiles:', err);
    }

    for (const p of profiles) {
      try {
        const login = await this.api.adminLoginAs(this.config.adminToken, p.userId);
        const account: DrivenAccount = {
          userId: String(p.userId),
          displayName: login.displayName,
          profile: p,
        };
        // 性格细项 / 行为参数 / 活跃曲线由档案经 TuningService 派生（见 ecs/derive-npc.ts）。
        const entity = registry.register(account, this.tuning);
        entity.auth = { token: login.token, expiresAt: Date.now() + 30 * 24 * 3600_000 };
        logger.info(`Driving @${p.handle} (id ${p.userId}, ${p.drivingMode})`);
      } catch (err) {
        logger.error(`Failed to bind @${p.handle} (id ${p.userId}):`, err);
      }
    }

    // 用 npc-state.db 的持久态恢复内态并做启动 Gap Mitigation（无行则保留新 NPC 默认）。
    this.npcState.loadInto(registry.getAll(), this.simNow(), this.clock?.scale ?? 1);

    // 合成粉丝盘子：未播种过（现值 0）的账号按档位确定性播种；已持久化的增长值不覆盖。
    for (const e of registry.getAll()) {
      if (e.flags.syntheticFollowers === 0) seedSyntheticFollowers(e, this.tuning);
    }

    // 生活线作者基线灌库（文件为准只作初始：该角色库里无任何生活线行才灌；运行态以库为准）。
    for (const e of registry.getAll()) {
      if (this.npcState.hasLifeLines(e.profile.userId)) continue;
      const base = readLifelineBaseline(this.config.dataDir, worldId, e.profile.handle, this.simNow());
      for (const line of base.lines) this.npcState.upsertLifeLine(e.profile.userId, line);
      if (base.lines.length) logger.info(`生活线基线灌库 @${e.profile.handle}：${base.lines.length} 条`);
    }

    const entityMap = new Map<string, Entity>(registry.getAll().map(e => [e.id, e]));
    // 引擎级运行时态（场景热度 + RNG），随世界切换/重启即弃。
    const runtime = new WorldRuntime();
    // 派系对立表：世界级注册表 data/worlds/<id>/rivals.json，缺省用默认。
    const rivals = this.loadRivals(worldId);
    // 话题注册表（L5-3 词汇桥：话题名→受众词，长青文件+活跃话题两源）。首建即刷一次快照。
    const topicRegistry = new TopicRegistry(this.config.dataDir, this.api, this.config.adminToken, this.tuning);
    await topicRegistry.refresh();
    // 氛围人口册（docs/m5-ambient-population.md）：锚点 + 长尾两层便宜人格。切世界时按锚点声明同步并重登拿 token。
    const ambientRoster = new AmbientRoster(this.config.dataDir, worldId, this.api, this.config.adminToken, this.tuning, rivals);
    const ambientCount = await ambientRoster.loadAndLogin();
    if (ambientCount) logger.info(`氛围人口：${ambientCount} 号已登录`);
    this.ambientRoster = ambientRoster;
    // 关注面（docs/m5-behavior-parity.md §1）：先加载各账号现有关注集（服务端真值，防重复 follow），
    // 再把 NPC 档案与锚点声明的初始关注只补不删地实体化（admin 批量端点幂等，重启不翻倍）。
    const followPages = this.tuning.get<number>('follow.followingLoadPages') ?? 10;
    for (const e of registry.getAll()) await loadFollowingState(e, this.api, followPages);
    try {
      await syncDeclaredFollows({
        api: this.api,
        adminToken: this.config.adminToken,
        dataDir: this.config.dataDir,
        worldId,
        entities: registry.getAll(),
        ambient: ambientRoster.list().map((a) => ({ userId: a.userId, handle: a.handle })),
      });
    } catch (err) {
      logger.warn(`初始关注实体化失败（下次切世界重试）：${String(err)}`);
    }
    // 初始关系声明（m5-player-presence.md §2.4）：她开局就认识谁、什么温度——只补不删地播进关系边。
    try {
      await seedInitialRelations({
        api: this.api,
        entities: registry.getAll(),
        ambient: ambientRoster.list().map((a) => ({ userId: a.userId, handle: a.handle })),
        simNow: this.simNow(),
      });
    } catch (err) {
      logger.warn(`初始关系播种失败（下次切世界重试）：${String(err)}`);
    }
    // 内容来源：措辞实现按驱动模式路由。模板实现常驻；库存实现常驻（消费不依赖 LLM——货是先前补进去的）；
    // 大模型实现（CA→RP）在 provider 就绪时挂上，纯大模型账号即经路由走大模型实时生成。
    const pool = new PoolContentSource();
    const inventory = new InventoryContentSource(this.npcState);
    const router = this.llm
      ? new ContentRouter({
          pool,
          inventory,
          llm: new LlmContentSource(this.llmFacade, this.llmScheduler, this.api, this.config.dataDir, this.config.adminToken),
        })
      : new ContentRouter({ pool, inventory });
    // Status 回写异步队列：有 LLM 时创建，无则 null（pure_llm 账号的回写不触发）。
    const statusQueue = this.llm
      ? new StatusWritebackQueue(this.llmFacade, this.llmScheduler, this.tuning, this.traceSink, this.config.dataDir, this.npcState)
      : null;
    // 生活线推演节奏器：有 LLM 才有第四类 agent（无 key 时生活线只剩作者手写基线，不推进）。
    const lifeRunner = this.llm
      ? new LifeRunner(this.llmFacade, this.llmScheduler, this.tuning, this.traceSink, this.npcState, this.api, this.config.dataDir)
      : null;
    this.lifeRunner = lifeRunner;
    // 剧情推演运行器（第六类 agent，docs/llm-layer/m5-story-agent.md）：写旁白/建调一时话题；
    // 控制口手动触发 + GmDirector 自动唤醒两条路。
    this.storyRunner = this.llm
      ? new StoryRunner(this.llmFacade, this.tuning, this.traceSink, this.npcState, this.api, this.config.dataDir, this.config.adminToken, () => registry.getAll())
      : null;
    // 纯 LLM 的 RP 回合（意向闹钟 + 事件唤起；她的动作不再走确定性掷骰）。
    const rpRounds = this.llm
      ? new RpRoundRunner(this.llmFacade, this.llmScheduler, this.tuning, this.traceSink, this.npcState, this.api, this.config.dataDir, this.config.adminToken)
      : null;
    // 私聊回合（m5-behavior-parity §4）：真人私信角色的应答 + 意向 dmTo 的主动私聊，半 LLM 与纯 LLM 共用。
    const dmRounds = this.llm
      ? new DmRoundRunner(this.llmFacade, this.llmScheduler, this.tuning, this.traceSink, this.npcState, this.api, this.config.dataDir, this.config.adminToken)
      : null;
    // 回复现写批（v2 §5.4）：级联点火与 watchThread 窄环的 pure_sim/氛围号回复攒进当 tick 一次调用集体写。
    const replyBatch = new ReplyBatchRunner(this.llmFacade, this.llmScheduler, ambientRoster);

    // 调度器软过期按世界 tuning 配置（批量补水等低优任务耐延迟；urgent 缺省不过期）。
    this.llmScheduler.setSoftExpire(this.tuning.get<Partial<Record<'urgent' | 'normal' | 'low', number>>>('scheduler.softExpireMs') ?? {});

    const systems: System[] = [
      // 状态机系统：每 tick 维护内态 + 跑 Activity FSM 驱动真站（取代旧三系统）。
      // 传内容池提供者（取最新）而非固定快照，支持热重载后立即生效。
      new StateMachineSystem(this.api, this.tuning, this.traceSink, this.npcState, () => this.loadedPools!, entityMap, runtime, rivals, router, statusQueue, lifeRunner, rpRounds, this.config.dataDir, topicRegistry, ambientRoster.getDefaultLanguage(), replyBatch, dmRounds),
      // 私信收件调度（m5-behavior-parity §4）：扫两档账号的未读会话，按 攒批窗口+在线延迟+离线看关系 排回复时机。
      new DmInbox(this.api, this.tuning, runtime, dmRounds, statusQueue),
      // 打包发布器（v2 主人执行）：库存里的"热帖+配套回复树"按楼层错峰发布，各楼说话人生成时已绑定，
      // 发布只执行不挑人；当事人现造专属号、楼主可再发言、主人不可用现造顶上。
      new PackagePublisher(this.api, this.tuning, this.npcState, this.traceSink, runtime, entityMap, topicRegistry, ambientRoster),
      // 氛围主人发布器（v2 主人执行）：册内氛围号名下的库存顶层帖到点让主人自己发出——错峰、
      // 主人不可用换条目不换嘴、条目一次性。sim 号名下的由其 FSM 到点自领（inventory-content-source）。
      new AmbientOwnerPublisher(this.api, this.tuning, this.npcState, this.traceSink, runtime, entityMap, topicRegistry, ambientRoster),
      // 氛围号一般顶层水贴（清单 #13）：零 LLM 模板拼装的日常底噪，默认关
      // （ambient.topLevelPostsPerTickPerAccount=0），且只从 allowedModes 含 'ambient' 的池组装。
      new AmbientChatter(this.api, this.tuning, this.npcState, this.traceSink, runtime, () => this.loadedPools!, ambientRoster),
      // 推送级联调度器（v2 §5.4 点火现写）：到点的延迟反应配好说话人与立场攒进现写批，tick 末一次调用集体写出。
      new CascadeScheduler(this.api, this.tuning, this.traceSink, this.npcState, () => this.loadedPools!, router, runtime, entityMap, rivals, topicRegistry, ambientRoster, ambientRoster.getDefaultLanguage(), statusQueue, rpRounds, this.config.dataDir, replyBatch),
      // 计数注水写回（L5-4）：周期性把顶层帖的浏览/赞/转注水量与合成粉丝盘子推进真站；
      // 注入的回复数由氛围号出面、模板拼装实体化为折叠回复（凑数填充位，点开折叠区真能看到）。
      new CountsWriteback(this.tuning, this.npcState, this.api, this.config.adminToken, topicRegistry, ambientRoster, runtime, ambientRoster.getDefaultLanguage(), () => this.loadedPools!),
      // 排程帖发布器（时间轴排未来帖）：作者排在"现在之后"的待发帖（世界文件 scheduled-posts.json）到点用
      // admin 代理发帖放出——发布端的又一个内容来源，与库存/模板并列。已发账本落 npc-state.db 防重、重启安全。
      new ScheduledPublisher(this.api, this.config.adminToken, this.config.dataDir, this.tuning, this.npcState, this.traceSink),
      // 真人帖观察器（拟真性防护，design.md「拟真性防护」）：轮询真人玩家册（aura.json）的近期顶层帖，
      // 按光环档位排氛围反应（#9，含现实冷漠基线）+ 过闸的帖入升格队列交自动导演过目（#10）。零 LLM 派活。
      new AuraWatcher(this.api, this.tuning, this.npcState, entityMap, runtime, topicRegistry, ambientRoster.getDefaultLanguage()),
      // 一时话题生命周期（docs/llm-layer/m5-story-agent.md §6.2）：升阶/热度衰减/退潮自动化——确定性机制，无 LLM 也跑。
      new TopicLifecycle(this.tuning, this.npcState, this.api, this.config.adminToken),
      // 自动导演（GM 导演层，docs/llm-layer/m5-gm-director.md）：零 LLM 唤醒控制器，按节律/事件到点
      // 自动跑剧情推演（开关在世界文件 gm.json，缺省关；无 LLM 时 runner 为 null、检查自然跳过）。
      (this.gmDirector = new GmDirector(this.tuning, this.npcState, this.config.dataDir, () => this.storyRunner)),
    ];
    // 库存水位补水（v2 有主生成）：有 LLM 才补（batch 环节内部再判可用）；无则库存空着、消费端自然落模板。
    // 补货前组说话人名单（pure_sim 实体 + 人口册），产出带归属入库，新素描当场实体化入册。
    if (this.llm) {
      systems.push(
        new InventoryRefill(
          this.llmFacade, this.llmScheduler, this.tuning, this.npcState, this.api, this.traceSink,
          this.config.dataDir, this.config.adminToken, entityMap, ambientRoster, rivals, runtime,
        ),
      );
    }

    // 铺历史（清单 #30）：非 System，控制口按需调用；复用批量写手 + 人口/话题/发帖客户端。
    this.historyBackfill = new HistoryBackfill(
      this.llmFacade, this.llmScheduler, this.tuning, this.api,
      this.config.dataDir, this.config.adminToken, entityMap, ambientRoster, rivals, runtime,
      topicRegistry, ambientRoster.getDefaultLanguage(),
    );

    this.session = { worldId, registry, systems };
    logger.info(`World ${worldId} ready: ${registry.count()} driven account(s)`);
  }

  /** 读世界派系对立表 rivals.json（FactionRivals）；缺失/不可解析用默认表。 */
  private loadRivals(worldId: string): FactionRivals {
    const file = path.join(this.config.dataDir, 'worlds', worldId, 'rivals.json');
    if (!existsSync(file)) return DEFAULT_FACTION_RIVALS;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as FactionRivals;
    } catch (err) {
      logger.warn(`读取 rivals.json 失败（用默认对立表）${file}:`, err);
    }
    return DEFAULT_FACTION_RIVALS;
  }

  /**
   * 为预览搭一个临时假想状态：取当前世界被驱动的该账号实体，深拷一份（不动真实体），
   * 把作者拨的滑块覆盖值写进对应位置（alignment 双轴 / 派生性格 / 运行时心情参数）。
   * 找不到该账号返回 null。
   */
  private previewEntity(handle: string, overrides?: Record<string, number | string>): Entity | null {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === handle);
    if (!e) return null;
    const clone: Entity = {
      ...e,
      profile: { ...e.profile, alignment: { ...e.profile.alignment }, persona: { ...e.profile.persona } },
      mood: { ...e.mood },
      vars: { ...e.vars },
    };
    for (const [k, v] of Object.entries(overrides ?? {})) {
      if (typeof v === 'string') {
        // 枚举参数的假想值（下拉拨的文本值）落文本池。
        if (this.tuning.viewFor(handle).get(k)?.kind === 'enum') clone.vars[k] = v;
        continue;
      }
      if (typeof v !== 'number') continue;
      if (k in clone.profile.alignment) (clone.profile.alignment as unknown as Record<string, number>)[k] = v;
      else if (k in clone.profile.persona) (clone.profile.persona as unknown as Record<string, number>)[k] = v;
      else clone.mood[k] = v;
    }
    return clone;
  }

  /** 默认预览任务（与 LlmContentSource 实时发顶层帖一致）。 */
  private previewTask(req: PromptPreviewRequest): string {
    return req.task?.trim() || '发一条顶层帖，符合你的人设与当前状态。';
  }

  /** 控制接口：手动触发一次生活线推演（验收/调试）。 */
  private async runLifelineHandler(req: { handle: string }): Promise<{ ok: boolean; summary?: string; error?: string }> {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === req.handle);
    if (!e) return { ok: false, error: `当前世界没有被驱动的账号 @${req.handle}` };
    if (!this.lifeRunner) return { ok: false, error: '未配置大模型（data/llm-config.json）' };
    try {
      const r = await this.lifeRunner.runNow(e, this.simNow(), 'manual');
      if (!r) return { ok: false, error: 'life 环节无可用模型' };
      return { ok: true, summary: r.applied.join('；') || r.summary };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  /** 控制接口：手动触发一次剧情推演（编辑器「排一段剧情」）。 */
  private async runStoryHandler(req: StoryRunRequest): Promise<StoryRunResponse> {
    if (!this.storyRunner) return { ok: false, error: '未配置大模型（data/llm-config.json）' };
    return this.storyRunner.runNow(req, this.simNow());
  }

  /** 控制接口：铺历史——生成一批历史帖草稿（清单 #30）。 */
  private async draftHistoryHandler(req: HistoryDraftRequest): Promise<HistoryDraftResponse> {
    if (!this.historyBackfill) return { ok: false, posts: [], threads: [], error: '无活动世界' };
    return this.historyBackfill.draft(req, this.simNow());
  }

  /** 控制接口：铺历史——把审核后的草稿以回溯时间戳发出（清单 #30）。 */
  private async commitHistoryHandler(req: HistoryCommitRequest): Promise<HistoryCommitResponse> {
    if (!this.historyBackfill) return { ok: false, postsCreated: 0, repliesCreated: 0, minted: 0, error: '无活动世界' };
    return this.historyBackfill.commit(req, this.simNow());
  }

  /** 控制接口：手改一条生活线运行态（编辑器经此写，单写者原则）。 */
  private async editLifelineHandler(req: { handle: string; entry: LifeLineEntry }): Promise<{ ok: boolean; error?: string }> {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === req.handle);
    if (!e) return { ok: false, error: `当前世界没有被驱动的账号 @${req.handle}` };
    if (!req.entry?.id || !req.entry.title || !req.entry.status) return { ok: false, error: 'entry 的 id/title/status 必填' };
    this.npcState.upsertLifeLine(e.profile.userId, req.entry);
    return { ok: true };
  }

  /** 控制接口：读某 NPC 的运行时变量现值（带来源标签与卡归属）+ 性格细项派生/生效值，供 NPC 设计器变量页。 */
  private npcVarsHandler(preq: { handle: string }): NpcVariablesResponse | { error: string } {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === preq.handle);
    if (!e) return { error: `当前世界没有被驱动的账号 @${preq.handle}` };
    const view = this.tuning.viewFor(preq.handle);
    const vars = view.runtime().map((m): NpcVariableValue => {
      // 文本卡现值在文本池 vars；数值卡在运行池 mood。
      const value = m.kind === 'enum'
        ? (typeof e.vars[m.key] === 'string' ? e.vars[m.key]! : m.enumDefault ?? null)
        : (typeof e.mood[m.key] === 'number' ? e.mood[m.key]! : null);
      return {
        key: m.key,
        displayName: m.displayName,
        value,
        kind: m.kind,
        range: m.range,
        ...(m.kind === 'enum' ? { values: m.values ?? [], ...(m.freeText ? { freeText: true } : {}) } : {}),
        llmAdjustable: m.llmAdjustable,
        ...(m.updateHint ? { updateHint: m.updateHint } : {}),
        origin: m.origin,
        source: m.source,
      };
    });
    // 基线 = 纯双轴派生（derivePersona 只读 alignment 与 personaOverrides，不带覆盖即得基线）；
    // 生效值 = 实体上的 persona（注册时已含档案覆盖）。
    const base = derivePersona({ alignment: { ...e.profile.alignment } } as NpcProfile, this.tuning) as unknown as Record<string, number>;
    const effective = e.profile.persona as unknown as Record<string, number>;
    const traits = TRAIT_NAMES.map(({ key }) => ({ key, base: base[key] ?? 0, effective: effective[key] ?? 0 }));
    return { handle: preq.handle, vars, traits };
  }

  /** 控制接口：写某 NPC 的一个运行时变量值（数值累积卡/文本卡可手改；夹取范围、记流水、立即落盘）。 */
  private setNpcVarHandler(preq: NpcVariableSetRequest): NpcVariableSetResponse {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === preq.handle);
    if (!e) return { ok: false, error: `当前世界没有被驱动的账号 @${preq.handle}` };
    const meta = this.tuning.viewFor(preq.handle).get(preq.key);
    if (!meta) return { ok: false, error: `未知变量「${preq.key}」` };
    if (meta.source !== 'runtime') return { ok: false, error: '该变量的值来自角色档案/关系，不在运行池，去对应编辑面改' };
    // 文本卡：值须为候选集内的文本（freeText 放宽），写文本池。
    if (meta.kind === 'enum') {
      const v = typeof preq.value === 'string' ? preq.value.trim() : '';
      if (!v) return { ok: false, error: '文本卡的 value 须为非空文本' };
      if (!meta.freeText && !(meta.values ?? []).includes(v)) {
        return { ok: false, error: `值「${v}」不在候选集（${(meta.values ?? []).join('/')}）` };
      }
      const before = e.vars[preq.key] ?? meta.enumDefault ?? '';
      e.vars[preq.key] = v;
      e.varLog.push({ atSim: this.simNow(), hand: 'author', key: preq.key, before, after: v });
      this.npcState.flush([e], this.simNow(), true);
      return { ok: true, value: v };
    }
    if (meta.kind !== 'cumulative') return { ok: false, error: '派生变量的值由公式现算，不能直接改（改公式或它引用的变量）' };
    if (typeof preq.value !== 'number' || !Number.isFinite(preq.value)) return { ok: false, error: 'value 须为有限数字' };
    const [lo, hi] = meta.range;
    const v = Math.min(hi, Math.max(lo, preq.value));
    const before = typeof e.mood[preq.key] === 'number' ? e.mood[preq.key]! : null;
    e.mood[preq.key] = v;
    e.varLog.push({ atSim: this.simNow(), hand: 'author', key: preq.key, before, after: v });
    this.npcState.flush([e], this.simNow(), true);
    return { ok: true, value: v };
  }

  /** 控制接口：某 NPC 的值变化流水（只读，新在前），供 NPC 设计器变量页展开。 */
  private varLogHandler(preq: { handle: string; key?: string; limit?: number }): NpcVariableLogResponse | { error: string } {
    const e = this.session?.registry.getAll().find((x) => x.profile.handle === preq.handle);
    if (!e) return { error: `当前世界没有被驱动的账号 @${preq.handle}` };
    // 先把该实体缓冲里未落盘的排空（force flush），保证「改完立刻看流水」不空窗。
    if (e.varLog.length) this.npcState.flush([e], this.simNow(), true);
    const limit = typeof preq.limit === 'number' && preq.limit > 0 ? Math.min(preq.limit, 500) : 50;
    return { handle: preq.handle, entries: this.npcState.listVarChanges(preq.handle, preq.key, limit) };
  }

  /** 预览路径的近期窗口装配：自我时间线走真站 API；预览暂无回复任务，串上文依赖给空实现。 */
  private async previewLive(e: Entity): Promise<PromptLiveContext> {
    const live = await assembleLiveContext(
      { api: this.api, postById: async () => undefined, threadReplies: async () => [] },
      e,
      this.tuning,
      this.simNow(),
    );
    live.lifeLines = this.npcState.listLifeLines(e.profile.userId);
    return live;
  }

  /** 控制接口：拼提示词预览（下行桥真引擎 + 近期窗口必给块 + 可拨维度），供编辑器预览面板。 */
  private async previewPrompt(preq: PromptPreviewRequest): Promise<PromptPreviewResponse | { error: string }> {
    const worldId = this.session?.worldId;
    if (!worldId) return { error: '模拟器未绑定世界' };
    const e = this.previewEntity(preq.handle, preq.overrides);
    if (!e) return { error: `当前世界没有被驱动的账号 @${preq.handle}` };
    const live = await this.previewLive(e);
    const prompt = buildPersonaPrompt(this.config.dataDir, worldId, e, this.previewTask(preq), this.tuning, undefined, { live });
    const dims = describePersonaDims(e, this.tuning.viewFor(preq.handle));
    return { system: prompt.system, sections: prompt.sections, dims };
  }

  /** 控制接口：就当前提示词真跑一次 RP（不跑 CA，使产出对应所见提示词）。 */
  private async runPrompt(preq: PromptPreviewRequest): Promise<PromptRunResponse> {
    const worldId = this.session?.worldId;
    if (!worldId) return { text: null, message: '模拟器未绑定世界' };
    // 与实际发帖同走 rp 环节的模型（预览所见即所得）。
    const rp = this.llm?.resolve('rp');
    if (!rp) return { text: null, message: '未配置大模型（data/llm-config.json）' };
    const e = this.previewEntity(preq.handle, preq.overrides);
    if (!e) return { text: null, message: `当前世界没有被驱动的账号 @${preq.handle}` };
    const live = await this.previewLive(e);
    const prompt = buildPersonaPrompt(this.config.dataDir, worldId, e, this.previewTask(preq), this.tuning, undefined, { live });
    try {
      const maxTokens = req<number>(this.tuning, 'context.rp.maxOutputTokens');
      const gen = await runRpGeneration(rp.provider, rp.model, this.llmScheduler, prompt.system, '', maxTokens);
      return gen ? { text: gen.text } : { text: null, message: '大模型未产出内容' };
    } catch (err) {
      return { text: null, message: `大模型调用失败：${String(err)}` };
    }
  }

  /** 控制接口：反向预览——贴一段“发生的事”，跑 Status agent 看参数怎么动。 */
  private async previewStatusHandler(preq: StatusPreviewRequest): Promise<StatusPreviewResponse> {
    const worldId = this.session?.worldId;
    if (!worldId) return { error: '模拟器未绑定世界' };
    // 与实时回写同走 status 环节的模型（预览所见即所得）。
    const st = this.llm?.resolve('status');
    if (!st) return { error: '未配置大模型（data/llm-config.json）' };
    const e = this.previewEntity(preq.handle, preq.overrides);
    if (!e) return { error: `当前世界没有被驱动的账号 @${preq.handle}` };
    try {
      const personaText = readCharacterProfile(this.config.dataDir, worldId, preq.handle);
      const lifeLines = this.npcState.listLifeLines(e.profile.userId);
      const ops = await runStatusManage(st.provider, st.model, this.llmScheduler, this.tuning, e, {
        eventDesc: preq.event,
        ...(personaText ? { personaText } : {}),
        ...(lifeLines.length ? { lifeLinesDesc: renderLifeLines(lifeLines) } : {}),
      });
      const result = applyParamOps(e, ops, this.tuning);
      return { ops, applied: result.applied, rejected: result.rejected };
    } catch (err) {
      return { error: `Status agent 调用失败：${String(err)}` };
    }
  }

  /** flush 旧世界运行时状态：强制把该世界全部 NPC 内态持久化到其 npc-state.db（切世界/停止时调用）。 */
  private flush(session: WorldSession): void {
    this.npcState.flush(session.registry.getAll(), this.simNow(), true);
    logger.info(`Flushed world ${session.worldId} NPC state (${session.registry.count()} accounts)`);
    this.lastFlushedWorldId = session.worldId;
    this.lastFlushAt = Date.now();
  }

  /** 监视世界与全局的池子文件目录；改动经防抖后热重载内容池（编辑器存盘即生效）。 */
  private watchPools(worldId: string): void {
    this.unwatchPools();
    const dirs = [
      path.join(this.config.dataDir, 'global-pools'),
      path.join(this.config.dataDir, 'worlds', worldId),
    ];
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          const f = filename.toString().replace(/\\/g, '/');
          if (!f.endsWith('.json')) return;
          // 世界级 LLM 策略：编辑器保存即热载（与 llm-config.json 同一防抖节奏）
          if (f === 'llm-policy.json') {
            if (this.llmReloadTimer) clearTimeout(this.llmReloadTimer);
            this.llmReloadTimer = setTimeout(() => {
              if (this.session) this.reloadLlmPolicy(this.session.worldId);
            }, 400);
            return;
          }
          // 变量面板热载（docs/m5-variable-cards.md §七）：世界卡目录 + 各角色的 variables.json。
          if (f.startsWith('variables/') || (f.startsWith('npcs/') && f.endsWith('/variables.json'))) {
            this.scheduleVarsReload();
            return;
          }
          if (!POOL_DIRS.includes(f.split('/')[0]!)) return; // 只关心池子相关子目录，避开 world.db-wal 等
          this.scheduleReload();
        });
        this.poolWatchers.push(w);
      } catch (err) {
        logger.warn(`监视池子目录失败 ${dir}:`, err);
      }
    }
  }

  private unwatchPools(): void {
    for (const w of this.poolWatchers) {
      try { w.close(); } catch { /* 已关则忽略 */ }
    }
    this.poolWatchers = [];
    if (this.reloadTimer) { clearTimeout(this.reloadTimer); this.reloadTimer = null; }
  }

  /** 防抖：文件多次写入合并为一次重载。 */
  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.reloadPools();
    }, 300);
  }

  private reloadPools(): void {
    if (!this.session) return;
    try {
      this.loadedPools = loadPools(this.config.dataDir, this.session.worldId);
      logger.info(`Content pools hot-reloaded for world ${this.session.worldId}: ${this.loadedPools.pools.length} 池`);
    } catch (err) {
      logger.error('内容池热重载失败:', err);
    }
  }
}
