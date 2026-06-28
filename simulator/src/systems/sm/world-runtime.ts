import type { TuningService } from '../../tuning/tuning-service.js';
import { seededRng } from '../../content-pool/assembler.js';
import { req } from './util.js';

/**
 * 引擎级世界运行时态（非 per-NPC、内存内、随世界切换/重启即弃）：场景热度 + 种子 RNG。
 * 忠实移植自 sim-lab `World` 中非帖子的那部分（帖子改由 worldView 实时读真站）。
 * 理由见计划：sceneHeat 数 sim-小时衰到 0 再积起，丢了不影响连贯（per-post birthSceneHeat 已落 sim_post_meta）。
 */

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class WorldRuntime {
  /** 各场景当前热度（发帖/互动累加、随时间衰减）。注水话题热度倍率来源（Phase 3）。 */
  readonly sceneHeat = new Map<string, number>();

  /** 当前场景热度（出生即定 birthSceneHeat 用，发帖加热前捕获）。 */
  sceneHeatOf(scene: string | undefined): number {
    return scene ? (this.sceneHeat.get(scene) ?? 0) : 0;
  }

  bumpSceneHeat(scene: string, amount: number): void {
    this.sceneHeat.set(scene, (this.sceneHeat.get(scene) ?? 0) + amount);
  }

  /** 场景热度随时间衰减（每 tick 调）。 */
  decaySceneHeat(simMinutes: number, tuning: TuningService): void {
    const dec = req<{ decayPerMin: number }>(tuning, 'sceneHeat').decayPerMin * simMinutes;
    for (const [scene, h] of this.sceneHeat) {
      const next = h - dec;
      if (next <= 0) this.sceneHeat.delete(scene);
      else this.sceneHeat.set(scene, next);
    }
  }

  /** 为某 NPC 本 tick 取一个种子化 RNG（同 handle+tick 可复现）。 */
  rngFor(handle: string, tick: number): () => number {
    return seededRng((hashSeed(handle) ^ (tick * 0x9e3779b1)) >>> 0);
  }
}
