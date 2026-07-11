import type { GmStatusResponse, StoryRunResponse } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { readNarrative } from '../state/lifeline-baseline.js';
import { localDay } from '../llm/usage-store.js';
import { readGmConfig } from './gm-config.js';
import { KV_LAST_STORY_RUN, type StoryTrigger } from './story-runner.js';
import { readPromotionQueue, clearPromotionQueue } from './aura-promotion.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/** 事件到点水位线：simNow 越过 startsAt 即"到点"；只在成功运行后推进（被拦时事件不丢）。 */
const KV_EVENT_WATERMARK = 'gm.eventWatermarkSim';
/** 从未有过剧情运行时的节律起点（开开关首轮检查时立）。 */
const KV_CADENCE_BASE = 'gm.cadenceBaseSim';
/** 当日自动运行计数（真实自然日；手动不计）。 */
const KV_DAILY = 'gm.dailyRuns';
/** 上次自动尝试的真实时刻（成败都记——预算没恢复/推演在飞时别每分钟撞一次）。 */
const KV_LAST_ATTEMPT_REAL = 'gm.lastAttemptRealMs';
/** 上次成功自动运行的状态行（编辑器「自动导演」区显示）。 */
const KV_LAST_AUTO = 'gm.lastAutoRun';

/** StoryRunner 的最小依赖面（冒烟拿桩顶替）。 */
export interface StoryRunnerLike {
  runNow(req: { guidance?: string }, simNow: number, trigger: StoryTrigger): Promise<StoryRunResponse>;
}

/**
 * 自动导演（GM 导演层，设计 docs/llm-layer/m5-gm-director.md）：零 LLM 的确定性唤醒控制器——
 * 剧情 agent 本体就是导演，这里只决定"什么时候替作者按一次「排一段剧情」"。
 * - 触发两类：节律（距上次剧情运行超 gm.cadenceSimHours 模拟小时；手动跑过即重置）、
 *   事件到点（旁白事件的 startsAt 越过水位线——排余波的天然时机；一次唤醒打包本批全部到点事件）。
 * - 成本护栏只吃真实时间（与内容节奏同一原则）：最小真实间隔 + 每日次数上限 + story 环节预算闸
 *   （预算不可用时 runNow 自己返回失败，这里跳过、闸开自愈）。
 * - 世界级开关在 gm.json（缺省关），每轮检查现读——改配置即生效。
 * 真实时间节流轮询（照 topic-lifecycle 姿势）；时钟暂停时模拟时间不走、节律与到点自然停。
 */
export class GmDirector implements System {
  readonly name = 'GmDirector';
  private lastCheckRealMs = 0;

  constructor(
    private tuning: TuningService,
    private store: NpcStateStore,
    private dataDir: string,
    /** 会话级 StoryRunner（无 LLM 时为 null——自动导演无从跑，检查直接跳过）。 */
    private getRunner: () => StoryRunnerLike | null,
    /** 真实时钟（冒烟注入假钟测频率闸/每日上限）。 */
    private nowReal: () => number = () => Date.now(),
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const interval = req<number>(this.tuning, 'gm.checkIntervalRealMs');
    const now = this.nowReal();
    if (now - this.lastCheckRealMs < interval) return;
    this.lastCheckRealMs = now;
    await this.maybeWake(tick.simTime);
  }

  /** 一轮唤醒检查（冒烟直调）。返回本轮成功触发的种类；没触发/被拦/失败返回 null。 */
  async maybeWake(simNow: number): Promise<'cadence' | 'event' | 'humanPost' | null> {
    const worldId = this.tuning.worldId;
    if (!worldId) return null;
    const cfg = readGmConfig(this.dataDir, worldId);
    if (!cfg.enabled) return null;

    // 首轮只立基线不触发（照 topic-lifecycle 先例）：刚开开关别把全部历史事件与积欠节律一口气当"到点"吃掉。
    const wmRaw = this.store.getWorldKv(KV_EVENT_WATERMARK);
    if (wmRaw === null) {
      this.store.setWorldKv(KV_EVENT_WATERMARK, String(simNow));
      if (this.store.getWorldKv(KV_LAST_STORY_RUN) === null) this.store.setWorldKv(KV_CADENCE_BASE, String(simNow));
      return null;
    }
    const watermark = Number(wmRaw);

    // 挑触发：事件到点优先（那次运行本来就是一次全面检视，节律顺带满足）→ 真人帖起势（#10）→ 节律。
    let trigger: StoryTrigger | null = null;
    const due = readNarrative(this.dataDir, worldId).filter((e) => e.startsAt > watermark && e.startsAt <= simNow);
    if (due.length) {
      trigger = { kind: 'event', dueEvents: due };
    } else {
      const promo = readPromotionQueue(this.store);
      if (promo.length) {
        trigger = { kind: 'humanPost', posts: promo };
      } else {
        const anchor = this.cadenceAnchor();
        const cadenceH = req<number>(this.tuning, 'gm.cadenceSimHours');
        if (anchor !== null && simNow - anchor >= cadenceH * 3_600_000) {
          trigger = { kind: 'cadence', sinceH: (simNow - anchor) / 3_600_000 };
        }
      }
    }
    if (!trigger) return null;

    // 成本护栏（真实时间）：最小间隔 + 每日上限。到点事件不豁免——被拦时水位不动、事件不丢，闸一开就补跑。
    const now = this.nowReal();
    const lastAttempt = Number(this.store.getWorldKv(KV_LAST_ATTEMPT_REAL) ?? 0);
    if (now - lastAttempt < req<number>(this.tuning, 'gm.minRealIntervalMinutes') * 60_000) return null;
    const daily = this.readDaily(now);
    if (daily.count >= req<number>(this.tuning, 'gm.dailyMaxRuns')) return null;

    const runner = this.getRunner();
    if (!runner) return null;

    // 尝试即记时刻：失败（预算超限/推演在飞/模型报错）也占一个间隔窗口，下个间隔再试而非每轮硬撞。
    this.store.setWorldKv(KV_LAST_ATTEMPT_REAL, String(now));
    const res = await runner.runNow({}, simNow, trigger);
    if (!res.ok) {
      logger.warn(`自动导演：本次唤醒未成（${trigger.kind}）：${res.error ?? '未知原因'}——下个间隔再试`);
      return null;
    }

    // 成功：真人帖升格候选已过导演之目，清队列（升不升由导演裁量，过目即消费——避免同批反复唤醒）。
    if (trigger.kind === 'humanPost') clearPromotionQueue(this.store);
    // 推进水位到当下（这次运行已读过全量旁白，含它自己刚写的回填）、计数、记状态行。
    this.store.setWorldKv(KV_EVENT_WATERMARK, String(simNow));
    this.store.setWorldKv(KV_DAILY, JSON.stringify({ day: daily.day, count: daily.count + 1 }));
    this.store.setWorldKv(KV_LAST_AUTO, JSON.stringify({
      atSim: simNow,
      atReal: now,
      trigger: trigger.kind,
      summary: (res.applied?.join('；') || res.summary || '无操作').slice(0, 200),
    }));
    const reason = trigger.kind === 'event' ? '事件到点' : trigger.kind === 'humanPost' ? '真人帖起势' : '节律';
    logger.info(`🎬 自动导演：${reason}触发的剧情推演完成`);
    return trigger.kind;
  }

  /** 节律起点：上次剧情运行（手动/自动都重置）；从未跑过则用开开关时立的基线。 */
  private cadenceAnchor(): number | null {
    const last = Number(this.store.getWorldKv(KV_LAST_STORY_RUN) ?? NaN);
    if (Number.isFinite(last)) return last;
    const base = Number(this.store.getWorldKv(KV_CADENCE_BASE) ?? NaN);
    return Number.isFinite(base) ? base : null;
  }

  private readDaily(nowReal: number): { day: string; count: number } {
    const today = localDay(nowReal);
    const raw = this.store.getWorldKv(KV_DAILY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { day?: string; count?: number };
        if (parsed.day === today && typeof parsed.count === 'number') return { day: today, count: parsed.count };
      } catch { /* 坏值当零 */ }
    }
    return { day: today, count: 0 };
  }

  /** 控制口 /gm/status（编辑器「自动导演」区状态行）。 */
  status(): GmStatusResponse {
    const worldId = this.tuning.worldId;
    const cfg = worldId ? readGmConfig(this.dataDir, worldId) : { enabled: false };
    let lastAutoRun: GmStatusResponse['lastAutoRun'] = null;
    const raw = this.store.getWorldKv(KV_LAST_AUTO);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as NonNullable<GmStatusResponse['lastAutoRun']>;
        if (typeof parsed?.summary === 'string') lastAutoRun = parsed;
      } catch { /* 还没自动跑过 */ }
    }
    const anchor = this.cadenceAnchor();
    return {
      enabled: cfg.enabled,
      todayRuns: this.readDaily(this.nowReal()).count,
      dailyMaxRuns: req<number>(this.tuning, 'gm.dailyMaxRuns'),
      lastAutoRun,
      nextCadenceAtSim: anchor !== null ? anchor + req<number>(this.tuning, 'gm.cadenceSimHours') * 3_600_000 : null,
    };
  }
}
