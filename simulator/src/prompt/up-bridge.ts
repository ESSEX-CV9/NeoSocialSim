import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { clampToRange } from '../state/param-engine.js';

/**
 * 上行桥（设计 docs/m5-llm-statemachine-bridge.md §3.2）：把 Status agent 的粗粒度操作翻成具体数值变化。
 *
 * agent 不直接填数字，只发两种操作：
 *  - 增量（delta）：在当前值上按「小/中/大幅」加减，尊重已积累历史，日常默认。
 *  - 状态（state）：把参数直接拽到某极端档（爆棚/扫地…），覆盖历史，仅用于「这一下彻底打到底/捧上天」。
 * 系统按每个参数在注册表里定义的「幅度梯子」与「状态档」翻成数值。
 *
 * 约束（§3.2）：只能操作标了 llmAdjustable 的累积型参数；档位是作者定义的闭集（agent 的 tool schema 即此闭集），
 * 越界/未知参数被拒、不改值。翻出的数值变化在参数引擎固定更新顺序的第③步应用（互动回写时机，非每 tick）。
 */

export type ParamOp =
  | { param: string; kind: 'delta'; level: string; direction: 'up' | 'down' }
  | { param: string; kind: 'state'; anchor: string };

export interface AppliedOp {
  param: string;
  before: number;
  after: number;
  note: string;
}
export interface RejectedOp {
  param: string;
  reason: string;
}
export interface UpBridgeResult {
  applied: AppliedOp[];
  rejected: RejectedOp[];
}

/** 应用一批参数操作到实体的参数池。返回逐条已应用/被拒明细（供轨迹与预览）。 */
export function applyParamOps(entity: Entity, ops: ParamOp[], tuning: TuningService): UpBridgeResult {
  const reg = tuning.params();
  const applied: AppliedOp[] = [];
  const rejected: RejectedOp[] = [];

  for (const op of ops) {
    const meta = reg.get(op.param);
    if (!meta) { rejected.push({ param: op.param, reason: '未知参数' }); continue; }
    if (meta.kind !== 'cumulative' || !meta.llmAdjustable) {
      rejected.push({ param: op.param, reason: '该参数不允许大模型调（非累积型或未标 llmAdjustable）' });
      continue;
    }
    const before = entity.mood[op.param] ?? 0;
    let after: number;
    let note: string;

    if (op.kind === 'delta') {
      const amount = meta.amplitudeLadder?.[op.level];
      if (typeof amount !== 'number') { rejected.push({ param: op.param, reason: `未知幅度档「${op.level}」` }); continue; }
      const signed = op.direction === 'up' ? amount : -amount;
      after = clampToRange(meta, before + signed);
      note = `增量 ${op.direction === 'up' ? '+' : '-'}${op.level}(${signed})`;
    } else {
      const v = meta.stateAnchors?.[op.anchor];
      if (typeof v !== 'number') { rejected.push({ param: op.param, reason: `未知状态档「${op.anchor}」` }); continue; }
      after = clampToRange(meta, v);
      note = `状态档「${op.anchor}」→${v}`;
    }

    entity.mood[op.param] = after;
    applied.push({ param: op.param, before, after, note });
  }

  return { applied, rejected };
}

/** 某参数对 agent 开放的操作闭集（供 Status agent 的 tool schema 与编辑器预览）。 */
export interface UpBridgeOption {
  param: string;
  /** 增量档名（如 小/中/大）。 */
  levels: string[];
  /** 状态档名（如 爆棚/偏高/中性/偏低/扫地）。 */
  anchors: string[];
}

/** 列出当前世界所有「大模型可调」的累积型参数及其档位闭集。 */
export function upBridgeOptions(tuning: TuningService): UpBridgeOption[] {
  return tuning
    .params()
    .cumulative()
    .filter((m) => m.llmAdjustable)
    .map((m) => ({
      param: m.name,
      levels: Object.keys(m.amplitudeLadder ?? {}),
      anchors: Object.keys(m.stateAnchors ?? {}),
    }));
}
