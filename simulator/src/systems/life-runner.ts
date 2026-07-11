import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { readLifelineBaseline, readNarrative, narrativeEventsFor, readConcerns } from '../state/lifeline-baseline.js';
import { readCharacterProfile } from '../prompt/persona-prompt.js';
import { assembleLiveContext } from '../prompt/live-context.js';
import { runLifeSimulation, type LifeRunReason, type LifeRunResult } from '../agents/life.js';
import { MediaVision } from '../llm/vision.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 生活线推演的节奏器（设计 docs/llm-layer/m5-context-assembly.md §3.4 节奏）：
 * - 常规：每 life.cadenceSimHours 模拟小时一次；
 * - gap：停机/跳钟后距上次推演超 life.gapSimHours，一次性把日子过完；
 * - 陈旧补：发帖前距上次推演超 life.staleBeforePostSimHours（由调度处查 isStale 触发）；
 * - 首次：从未推演过（作者没写基线时由它反推起始生活线）。
 * 异步跑不阻塞 tick（照 Status 回写队列的姿势：inflight 守卫 + fire-and-forget，限流靠 LLMScheduler）。
 * 每次推演完整落 gm_agent_log（kind='life'，detail=提示词+工具链+产出，供观测面板回放）。
 * 推演对象=核心 NPC（pure_llm + half_llm，设计 m5-context-assembly §7"每个核心 NPC 维护生活线"）；
 * 半 LLM 的推演不排发帖计划（调度归引擎，agents/life.ts lifePlansOwnPosts），可经 life.halfLlmEnabled 关闭省调用。
 */
export class LifeRunner {
  private inflight = new Set<string>();
  /** 视觉服务（素材候选 caption 与 alt 沉淀）；环节不可用时内部自然降级。 */
  private readonly vision: MediaVision;

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private api: ApiClient,
    private dataDir: string,
  ) {
    this.vision = new MediaVision(llm, api, tuning);
  }

  /** 此刻该不该推演、以什么理由。不该返回 null。 */
  reasonFor(entity: Entity, simNow: number): LifeRunReason | null {
    const mode = entity.profile.drivingMode;
    if (mode !== 'pure_llm' && !(mode === 'half_llm' && req<boolean>(this.tuning, 'life.halfLlmEnabled'))) return null;
    const last = entity.flags.lastLifeRunAt;
    if (last === 0) return 'first';
    const elapsed = simNow - last;
    if (elapsed >= req<number>(this.tuning, 'life.gapSimHours') * 3_600_000) return 'gap';
    if (elapsed >= req<number>(this.tuning, 'life.cadenceSimHours') * 3_600_000) return 'cadence';
    return null;
  }

  /** 发帖前的陈旧判定（调度处触发 stale 补推演用）。 */
  isStale(entity: Entity, simNow: number): boolean {
    const last = entity.flags.lastLifeRunAt;
    if (last === 0) return true;
    return simNow - last >= req<number>(this.tuning, 'life.staleBeforePostSimHours') * 3_600_000;
  }

  /** 该角色是否有一次推演正在跑。 */
  isRunning(entity: Entity): boolean {
    return this.inflight.has(entity.profile.userId);
  }

  /** 异步触发一次推演（不阻塞 tick；同角色并发去重）。 */
  maybeRun(entity: Entity, simNow: number, reason: LifeRunReason): void {
    if (this.inflight.has(entity.profile.userId)) return;
    if (this.inflight.size >= req<number>(this.tuning, 'life.concurrency')) return; // 下 tick 再来
    this.inflight.add(entity.profile.userId);
    void this.runNow(entity, simNow, reason)
      .catch((err) => logger.error(`生活线推演失败 @${entity.profile.handle}:`, err))
      .finally(() => this.inflight.delete(entity.profile.userId));
  }

  /** 同步等待一次推演（控制口手动触发用）。 */
  async runNow(entity: Entity, simNow: number, reason: LifeRunReason): Promise<LifeRunResult | null> {
    const resolved = this.llm.resolve('life');
    if (!resolved) return null;
    const worldId = this.tuning.worldId;
    if (!worldId) return null;
    const handle = entity.profile.handle;

    // 备料：人设 + 剧情引导 + 生活线全量（含私密与归档索引）+ 可闻旁白 + 近期窗口 + 现有意向。
    const live = await assembleLiveContext(
      { api: this.api, postById: async () => undefined, threadReplies: async () => [] },
      entity, this.tuning, simNow,
    );
    const all = this.store.listLifeLines(entity.profile.userId, { includeArchived: true });
    live.lifeLines = all.filter((l) => !l.archived);
    const baseline = readLifelineBaseline(this.dataDir, worldId, handle, simNow);
    const narrative = narrativeEventsFor(readNarrative(this.dataDir, worldId), handle, simNow);
    // 心事档案（剧情 agent / 作者维护）：只喂还惦记着的（open），了结的不再进推演。
    const concerns = readConcerns(this.dataDir, worldId, handle).filter((c) => c.status === 'open');

    const result = await runLifeSimulation(
      resolved.provider, resolved.model, this.scheduler, this.tuning, this.store, this.api, entity,
      {
        personaText: readCharacterProfile(this.dataDir, worldId, handle),
        ...(baseline.guidance ? { guidance: baseline.guidance } : {}),
        live,
        archivedSummaries: all.filter((l) => l.archived).map((l) => l.archiveSummary ?? l.title),
        narrative,
        ...(concerns.length ? { concerns } : {}),
        pendingIntents: this.store.listIntents(entity.profile.userId),
        reason,
      },
      simNow,
      {
        vision: this.vision,
        // 推演的"写手"就是 life 环节模型：作者开关 + 该模型带能看图标记时素材候选直接带缩略图
        directVision: this.llm.media().directVision && resolved.vision === true,
      },
    );

    entity.flags.lastLifeRunAt = simNow;
    this.trace.emitAgentLog({
      at: Date.now(),
      simTime: simNow,
      kind: 'life',
      taskLabel: `Life:@${handle}`,
      summary: `[${reason}] ${result.applied.join('；') || '无操作'}｜${result.summary.slice(0, 200)}`,
      detail: JSON.stringify({ reason, userMessage: result.userMessage, log: result.log, applied: result.applied, summary: result.summary }),
    });
    logger.info(`🌱 生活线推演完成 @${handle}（${reason}）：${result.applied.join('；') || '无操作'}`);
    return result;
  }
}
