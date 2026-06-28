import type { System, Entity, TickContext } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { SIM_MS_PER_HOUR, SIM_MS_PER_MINUTE } from './sm/util.js';
import { maintain } from './sm/maintain.js';

/**
 * 每 tick 推进 NPC 内态衰减（mood/记忆/关系/话题厌倦/精力/无聊/注意超时）。
 * 时间步长按 ctx.simTime 增量推算（复用既有虚拟时钟，不自行步进 sim 时间）。
 * Phase 1：内态维护与持久化先行，行为仍由旧三系统驱动；行为 FSM 在 Phase 2 接入。
 */
export class MaintainSystem implements System {
  readonly name = 'MaintainSystem';
  private lastSimTime = 0;

  constructor(private tuning: TuningService) {}

  update(entities: Entity[], ctx: TickContext): Promise<void> {
    const simTime = ctx.simTime;
    // 首拍（或切世界后首拍）只锚定时间、不衰减，避免用 0 起点算出巨大 simMinutes。
    if (this.lastSimTime === 0) {
      this.lastSimTime = simTime;
      return Promise.resolve();
    }
    const deltaSimMs = simTime - this.lastSimTime;
    this.lastSimTime = simTime;
    // 时钟暂停/回拨（god-mode setTime 倒拨）则本拍不衰减。
    if (deltaSimMs <= 0) return Promise.resolve();
    const simMinutes = deltaSimMs / SIM_MS_PER_MINUTE;
    const simHours = deltaSimMs / SIM_MS_PER_HOUR;
    for (const e of entities) maintain(e, simMinutes, simHours, simTime, this.tuning);
    return Promise.resolve();
  }
}
