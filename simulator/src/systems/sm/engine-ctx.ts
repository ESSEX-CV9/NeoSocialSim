import type { LoadedPools } from '@socialsim/shared';
import type { ApiClient } from '../../api-client.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import type { TraceSink } from '../../trace/trace-sink.js';
import type { NpcStateStore } from '../../state/npc-state-store.js';
import type { Entity } from '../../ecs/types.js';
import type { WorldView } from './world-view.js';
import type { WorldRuntime } from './world-runtime.js';
import type { FactionRivals } from './faction-rivals.js';

/**
 * 状态机一 tick 的运行上下文：把行为系统需要的依赖打成一包，避免每个函数十几个形参。
 * 读真站经 view、写真站经 api、内态在 entity 组件、引擎运行时态在 runtime、轨迹经 trace。
 */
export interface EngineCtx {
  api: ApiClient;
  tuning: TuningService;
  trace: TraceSink;
  store: NpcStateStore;
  pools: () => LoadedPools;
  view: WorldView;
  runtime: WorldRuntime;
  /** userId(string) → 被驱动实体；用于把回复后果作用到被回复的驱动 NPC（receiveReply）。 */
  entityMap: Map<string, Entity>;
  rivals: FactionRivals;
  simNow: number;
  tickNumber: number;
  log: (m: string) => void;
}
