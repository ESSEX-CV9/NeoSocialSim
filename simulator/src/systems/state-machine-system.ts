import type { LoadedPools } from '@socialsim/shared';
import type { System, Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { logger } from '../logger.js';
import { SIM_MS_PER_HOUR, SIM_MS_PER_MINUTE, req } from './sm/util.js';
import { maintain } from './sm/maintain.js';
import {
  energyCosts,
  energyThresholds,
  resetBoredom,
  spendEnergy,
} from './sm/mood.js';
import { boredomWakeFloor, isAgentDriven, isOnline, lurkingWakeProb, pBrowsingToComposing, setState, stateExpired, usesLlmContent } from './sm/activity.js';
import { composeTopPost } from './sm/posting.js';
import { browseAndReact, watchThread } from './sm/reply.js';
import { WorldView } from './sm/world-view.js';
import { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import type { TopicRegistry } from './sm/topic-registry.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource } from '../content-source/types.js';
import { PoolContentSource } from '../content-source/pool-content-source.js';
import { ContentRouter } from '../content-source/router.js';
import { maybeFlushStatusEvents, type StatusWritebackQueue } from './status-writeback-queue.js';
import type { LifeRunner } from './life-runner.js';
import type { RpRoundRunner } from './rp-round.js';
import type { ReplyBatchRunner } from './reply-batch-runner.js';
import type { DmRoundRunner } from './dm-round.js';
import { scanInboundMail } from './inbound-mail.js';

/**
 * 状态机系统：忠实移植 sim-lab `engine.ts` 的 tick——每 tick 维护内态（衰减）+ 跑 Activity FSM，
 * 取代 Phase 1 的 MaintainSystem 与旧三系统（posting/interaction/cascade）。直接驱动真站：
 * 读经 WorldView（每 tick 一次全局流）、写经 ApiClient、内态在 Entity 组件、引擎运行时态在 WorldRuntime。
 * Phase 2：确定性五态（Offline/Lurking/Browsing/Composing/InThread）。
 * 戏剧态（Beefing/Hyped/Tilted）+ 升级 + 死帖 + LLM 三路属 Phase 3/5。
 */
export class StateMachineSystem implements System {
  readonly name = 'StateMachineSystem';
  private lastSimTime = 0;
  private view: WorldView;
  private contentSource: ContentSource;
  private statusQueue: StatusWritebackQueue | null;

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private getPools: () => LoadedPools,
    private entityMap: Map<string, Entity>,
    private runtime: WorldRuntime,
    private rivals: FactionRivals,
    contentSource?: ContentSource,
    statusQueue?: StatusWritebackQueue | null,
    private lifeRunner: LifeRunner | null = null,
    private rpRounds: RpRoundRunner | null = null,
    /** 世界数据根目录（引擎直读世界文件夹配置用，如形态类别注册表）。冒烟不传时相关功能静默停用。 */
    private dataDir: string = '',
    /** 话题注册表（话题名→受众词的词汇桥，L5-3）。冒烟不传时匹配退回仅按 scene 原词。 */
    private topics: TopicRegistry | null = null,
    /** 世界默认内容语言（身份语法 defaultLanguage）；无 language 标记的账号/库存回落到它。冒烟不传时不限语言。 */
    private worldLanguage: string = '',
    /** 回复现写批收集器（v2 §5.4）：watchThread 窄环的 pure_sim 回复攒进当 tick 批（tick 末由级联调度器冲批）。冒烟不传走确定性老路。 */
    private replyBatch: ReplyBatchRunner | null = null,
    /** 私聊回合（m5-behavior-parity §4）：意向带 dmTo 时到点开私聊而非发帖。冒烟不传时 dm 意向按过期规则处理。 */
    private dmRounds: DmRoundRunner | null = null,
  ) {
    this.view = new WorldView(api, store);
    this.contentSource = contentSource ?? new ContentRouter({ pool: new PoolContentSource() });
    this.statusQueue = statusQueue ?? null;
  }

  async update(entities: Entity[], tick: TickContext): Promise<void> {
    const simNow = tick.simTime;
    const deltaSimMs = this.lastSimTime === 0 ? 0 : Math.max(0, simNow - this.lastSimTime);
    this.lastSimTime = simNow;
    const simMinutes = deltaSimMs / SIM_MS_PER_MINUTE;
    const simHours = deltaSimMs / SIM_MS_PER_HOUR;

    const scanLimit = req<number>(this.tuning, 'reaction.browseScanLimit');
    await this.view.refresh(scanLimit);
    this.topics?.maybeRefresh(); // 词汇桥快照按真实时间节流刷新（脱钩，不阻塞 tick）

    const ctx: EngineCtx = {
      api: this.api,
      tuning: this.tuning,
      dataDir: this.dataDir,
      trace: this.trace,
      store: this.store,
      pools: this.getPools,
      contentSource: this.contentSource,
      view: this.view,
      runtime: this.runtime,
      entityMap: this.entityMap,
      rivals: this.rivals,
      ...(this.topics ? { topics: this.topics } : {}),
      ...(this.worldLanguage ? { worldLanguage: this.worldLanguage } : {}),
      statusQueue: this.statusQueue,
      rpRounds: this.rpRounds,
      replyBatch: this.replyBatch,
      simNow,
      tickNumber: tick.tickNumber,
      log: (m: string) => logger.info(m),
    };

    for (const e of entities) {
      maintain(e, simMinutes, simHours, simNow, this.tuning);
      // 送信员（设计 §4.1/§4.3）：引擎外（真人/非驱动账号）的互动经她的通知流送达纯 LLM 账号。
      try {
        await scanInboundMail(e, ctx);
      } catch (err) {
        logger.error(`inbound mail scan error for @${e.profile.handle}:`, err);
      }
      // Status 回写统一触发点：在线的 LLM 档账号（pure_llm / half_llm——半 LLM 走完整 CA→RP→Status 管线，
      // 设计 bridge §6.2）攒的事件满足条件即打包入队（发帖多但不刷时间线的账号也覆盖）。
      if (this.statusQueue && (isAgentDriven(e) || usesLlmContent(e)) && isOnline(e, simNow, this.tuning)) {
        maybeFlushStatusEvents(e, this.statusQueue, this.tuning, simNow);
      }
      // 生活线推演节奏检查（首次/每模拟天/gap；异步跑不阻塞 tick）。不要求在线——日子离线也在过。
      if (this.lifeRunner) {
        const reason = this.lifeRunner.reasonFor(e, simNow);
        if (reason) this.lifeRunner.maybeRun(e, simNow, reason);
      }
      // 意向闹钟（设计 §4.2）：纯 LLM 的发帖时刻来自她自己排的计划，引擎到点叫她。
      // 太晚的过期计划直接放弃（社交网络不补发昨天的帖）；生活线太陈旧先补推演、下 tick 再发。
      if (this.rpRounds && e.profile.drivingMode === 'pure_llm' && !e.flags.agentBusy) {
        const due = this.store.listIntents(e.profile.userId).find((i) => i.dueAt <= simNow);
        if (due) {
          const maxLateMs = req<number>(this.tuning, 'life.rpRound.intentMaxLateSimHours') * 3_600_000;
          if (simNow - due.dueAt > maxLateMs) {
            this.store.setIntentStatus(e.profile.userId, due.id, 'skipped');
            logger.info(`⏰ 过期计划放弃 @${e.profile.handle}：「${due.note}」（晚了 ${((simNow - due.dueAt) / 3_600_000).toFixed(1)} 小时）`);
          } else if (this.lifeRunner?.isStale(e, simNow)) {
            if (!this.lifeRunner.isRunning(e)) this.lifeRunner.maybeRun(e, simNow, 'stale');
          } else if (due.dmTo) {
            // 私聊意向（m5-behavior-parity §4）：到点开的是私聊回合，不是发帖回合。
            if (this.dmRounds) this.dmRounds.maybeRunProactive(e, due, { simNow, statusQueue: this.statusQueue, log: ctx.log });
            else this.store.setIntentStatus(e.profile.userId, due.id, 'skipped');
          } else {
            this.rpRounds.maybeRunIntent(e, due, ctx);
          }
        }
      }
      try {
        await stepFsm(e, ctx);
      } catch (err) {
        logger.error(`stepFsm error for @${e.profile.handle}:`, err);
      }
    }
    this.runtime.decaySceneHeat(simMinutes, this.tuning);
  }
}

/** Activity FSM 一拍（Phase 2 五态）。忠实移植 sim-lab `engine.stepFsm` 的确定性分支。 */
async function stepFsm(entity: Entity, ctx: EngineCtx): Promise<void> {
  const { tuning, simNow } = ctx;
  const rng = ctx.runtime.rngFor(entity.profile.handle, ctx.tickNumber);
  const online = isOnline(entity, simNow, tuning);
  const tired = energyThresholds(tuning).tired;

  switch (entity.activity.state) {
    case 'Offline':
      if (online) setState(entity, 'Lurking', simNow);
      break;

    case 'Lurking':
      if (!online) { setState(entity, 'Offline', simNow); break; }
      if (entity.mood.energy < energyThresholds(tuning).wake) break; // 精力没回够前继续休息
      if (entity.mood.boredom >= boredomWakeFloor(tuning) || rng() < lurkingWakeProb(entity, tuning)) {
        setState(entity, 'Browsing', simNow);
      }
      break;

    case 'Browsing': {
      if (!online) { setState(entity, 'Lurking', simNow); break; }
      if (entity.mood.energy < tired) { setState(entity, 'Lurking', simNow); break; }
      // 纯 LLM 退出确定性触发与互动（设计 §4.1/§4.3）：不掷骰子发帖、不替她赞/回。
      // 她的动作来自意向闹钟、事件唤起与闲逛回合（m5-player-presence.md §1.2——她在刷的时刻
      // 按节律唤起一个没有任务的回合，刷到什么理不理归她）；FSM 维持在线节律。
      if (isAgentDriven(entity)) {
        ctx.rpRounds?.maybeRunBrowse(entity, ctx, rng);
        break;
      }
      if (rng() < pBrowsingToComposing(entity, simNow, tuning)) { setState(entity, 'Composing', simNow); break; }
      // 浏览只顺手点赞（回复量已改由推送级联配给）；被回复而进串接话由 receiveReply 触发。
      await browseAndReact(entity, ctx, rng);
      break;
    }

    case 'Composing': {
      if (isAgentDriven(entity)) { setState(entity, 'Browsing', simNow); break; } // 兜底：纯 LLM 不该进此态
      if (usesLlmContent(entity)) {
        // 半 LLM：一次生成是完整 CA→RP 管线（几十秒级），不能同步阻塞整个 tick 循环——
        // 脱钩执行（同 rp-round 范式），agentBusy 防重入（render 入口同步置位）；精力/无聊在成功后结算。
        if (!entity.flags.agentBusy) {
          void composeTopPost(entity, ctx, rng)
            .then((posted) => {
              if (posted) { spendEnergy(entity, energyCosts(tuning).compose); resetBoredom(entity, tuning); }
            })
            .catch((err) => ctx.log(`半 LLM 发帖失败 @${entity.profile.handle}：${String(err)}`));
        }
        setState(entity, 'Browsing', simNow);
        break;
      }
      const posted = await composeTopPost(entity, ctx, rng);
      if (posted) { spendEnergy(entity, energyCosts(tuning).compose); resetBoredom(entity, tuning); }
      setState(entity, 'Browsing', simNow);
      break;
    }

    case 'InThread': {
      if (!online) { setState(entity, 'Lurking', simNow); break; }
      if (entity.mood.energy < tired) { setState(entity, 'Lurking', simNow); break; }
      if (isAgentDriven(entity)) { setState(entity, 'Browsing', simNow); break; } // 纯 LLM 不做确定性追串回帖
      if (stateExpired(entity, simNow, tuning)) { setState(entity, 'Browsing', simNow); break; }
      const acted = await watchThread(entity, ctx, rng);
      if (!acted && entity.activity.state === 'InThread') setState(entity, 'Browsing', simNow);
      break;
    }

    default:
      // Beefing/Hyped/Tilted 属 Phase 3，Phase 2 不应进入；兜底回 Lurking/Offline。
      setState(entity, online ? 'Lurking' : 'Offline', simNow);
  }
}
