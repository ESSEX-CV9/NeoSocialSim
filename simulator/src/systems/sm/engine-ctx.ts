import type { LoadedPools } from '@socialsim/shared';
import type { ApiClient } from '../../api-client.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import type { TraceSink } from '../../trace/trace-sink.js';
import type { NpcStateStore } from '../../state/npc-state-store.js';
import type { Entity } from '../../ecs/types.js';
import type { WorldView } from './world-view.js';
import type { WorldRuntime } from './world-runtime.js';
import type { FactionRivals } from './faction-rivals.js';
import type { ContentSource } from '../../content-source/types.js';
import type { StatusWritebackQueue } from '../status-writeback-queue.js';
import type { RpRoundRunner } from '../rp-round.js';
import type { ReplyBatchRunner } from '../reply-batch-runner.js';
import type { TopicRegistry } from './topic-registry.js';

/**
 * 状态机一 tick 的运行上下文：把行为系统需要的依赖打成一包，避免每个函数十几个形参。
 * 读真站经 view、写真站经 api、内态在 entity 组件、引擎运行时态在 runtime、轨迹经 trace。
 */
export interface EngineCtx {
  api: ApiClient;
  tuning: TuningService;
  /** 世界数据根目录（引擎直读世界文件夹配置用，如形态类别注册表）。冒烟等未传时为 ''（相关功能静默停用）。 */
  dataDir: string;
  trace: TraceSink;
  store: NpcStateStore;
  pools: () => LoadedPools;
  /** 措辞接口：状态机产出动作请求 → 内容来源产文字（模板/库存/大模型，按 drivingMode 路由）。 */
  contentSource: ContentSource;
  view: WorldView;
  runtime: WorldRuntime;
  /** userId(string) → 被驱动实体；用于把回复后果作用到被回复的驱动 NPC（receiveReply）。 */
  entityMap: Map<string, Entity>;
  rivals: FactionRivals;
  /** 话题注册表（话题名→受众词的词汇桥，L5-3）。冒烟未传时相关匹配静默退回仅按 scene 原词。 */
  topics?: TopicRegistry;
  /** 世界默认内容语言（身份语法 defaultLanguage）：无 language 标记的账号/库存回落到它。冒烟未传时按 'zh'。 */
  worldLanguage?: string;
  /** 异步回写队列：pure_llm 账号的互动事件入队，不阻塞 tick。无 LLM 时为 null。 */
  statusQueue: StatusWritebackQueue | null;
  /** 纯 LLM 的 RP 回合（意向闹钟/事件唤起）。无 LLM 时为 null。 */
  rpRounds: RpRoundRunner | null;
  /** 回复现写批收集器（v2 §5.4）：pure_sim 的零散便宜回复攒进当 tick 一次调用。无 LLM/冒烟未传时为空。 */
  replyBatch?: ReplyBatchRunner | null;
  simNow: number;
  tickNumber: number;
  log: (m: string) => void;
}
