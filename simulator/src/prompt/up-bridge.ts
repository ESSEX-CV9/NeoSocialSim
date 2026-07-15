import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { ParamOp, AppliedOp, RejectedOp, UpBridgeResult } from '@socialsim/shared';
import { clampToRange } from '../state/param-engine.js';

/**
 * 上行桥（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §3.2）：把 Status agent 的粗粒度操作翻成具体数值变化。
 *
 * agent 不直接填数字，只发两种操作：
 *  - 增量（delta）：在当前值上按「小/中/大幅」加减，尊重已积累历史，日常默认。
 *  - 状态（state）：把参数直接拽到某极端档（爆棚/扫地…），覆盖历史，仅用于「这一下彻底打到底/捧上天」。
 * 系统按每个参数在注册表里定义的「幅度梯子」与「状态档」翻成数值。
 *
 * 约束（§3.2）：只能操作标了 llmAdjustable 的累积型参数；档位是作者定义的闭集（agent 的 tool schema 即此闭集），
 * 越界/未知参数被拒、不改值。翻出的数值变化在参数引擎固定更新顺序的第③步应用（互动回写时机，非每 tick）。
 */

// 类型从 shared 导入，本文件 re-export 供 simulator 内部消费者不改 import 路径。
export type { ParamOp, AppliedOp, RejectedOp, UpBridgeResult };

/** 应用一批参数操作到实体的参数池。返回逐条已应用/被拒明细（供轨迹与预览）。 */
export function applyParamOps(entity: Entity, ops: ParamOp[], tuning: TuningService): UpBridgeResult {
  const reg = tuning.params();
  const applied: AppliedOp[] = [];
  const rejected: RejectedOp[] = [];

  for (const op of ops) {
    const meta = reg.get(op.param);
    if (!meta) { rejected.push({ param: op.param, reason: '未知参数' }); continue; }
    if (!meta.llmAdjustable) {
      rejected.push({ param: op.param, reason: '该参数不允许大模型调（未标 llmAdjustable）' });
      continue;
    }

    // 枚举参数：只认 set（docs/m5-enum-params.md §5）；值须在候选集（freeText 放宽）。写入文本池 entity.vars。
    if (meta.kind === 'enum') {
      if (op.kind !== 'set') {
        rejected.push({ param: op.param, reason: '枚举参数只接受 set 操作' });
        continue;
      }
      const v = op.value.trim();
      if (!v) { rejected.push({ param: op.param, reason: 'set 值为空' }); continue; }
      if (!meta.freeText && !(meta.values ?? []).includes(v)) {
        rejected.push({ param: op.param, reason: `值「${v}」不在候选集（${(meta.values ?? []).join('/')}）` });
        continue;
      }
      const beforeV = entity.vars[op.param] ?? meta.enumDefault ?? '';
      entity.vars[op.param] = v;
      applied.push({ param: op.param, before: beforeV, after: v, note: `设值「${beforeV}」→「${v}」` });
      continue;
    }

    if (op.kind === 'set') {
      rejected.push({ param: op.param, reason: 'set 只用于枚举参数' });
      continue;
    }
    if (meta.kind !== 'cumulative') {
      rejected.push({ param: op.param, reason: '该参数不允许大模型调（非累积型）' });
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
  /** 增量档名（如 小/中/大）。枚举参数为空。 */
  levels: string[];
  /** 状态档名（如 爆棚/偏高/中性/偏低/扫地）。枚举参数为空。 */
  anchors: string[];
  /** 枚举参数：set 的候选值（freeText 时仅作提示）。 */
  setValues?: string[];
  /** 枚举参数：是否允许自由填。 */
  freeText?: boolean;
}

/** 列出当前世界所有「大模型可调」的参数及其操作闭集（累积型=档位；枚举型=set 候选值）。 */
export function upBridgeOptions(tuning: TuningService): UpBridgeOption[] {
  const reg = tuning.params();
  const numeric = reg
    .cumulative()
    .filter((m) => m.llmAdjustable)
    .map((m) => ({
      param: m.name,
      levels: Object.keys(m.amplitudeLadder ?? {}),
      anchors: Object.keys(m.stateAnchors ?? {}),
    }));
  const enums = reg
    .enums()
    .filter((m) => m.llmAdjustable)
    .map((m) => ({
      param: m.name,
      levels: [],
      anchors: [],
      setValues: m.values ?? [],
      freeText: m.freeText === true,
    }));
  return [...numeric, ...enums];
}
