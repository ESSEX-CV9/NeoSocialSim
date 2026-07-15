import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { ParamOp, AppliedOp, RejectedOp, UpBridgeResult } from '@socialsim/shared';
import type { VariableView } from '../state/variable-registry.js';
import { clampToRange } from '../state/param-engine.js';

/**
 * 上行桥（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §3.2 + docs/m5-variable-cards.md §十）：
 * 把 Var agent（回写）的粗粒度操作翻成具体数值变化。
 *
 * agent 不直接填数字，只发三种操作：
 *  - 增量（delta）：数值卡在当前值上按「小/中/大幅」加减，尊重已积累历史，日常默认。
 *  - 状态（state）：数值卡直接拽到某极端档（爆棚/扫地…），覆盖历史。
 *  - 设值（set）：文本卡设为某候选值。
 * 档位与候选集来自**该角色的变量视图**（她自己的候选集、她自己的梯子——重写生效）；
 * 越界/未知变量被拒、不改值。应用成功的操作追加值变化流水（hand='agent'，随内态 flush 落账）。
 */

// 类型从 shared 导入，本文件 re-export 供 simulator 内部消费者不改 import 路径。
export type { ParamOp, AppliedOp, RejectedOp, UpBridgeResult };

/**
 * 应用一批变量操作到实体。返回逐条已应用/被拒明细（供轨迹与预览）。
 * simNow 给了才记值变化流水（预览路径传 undefined = 不记账，克隆实体即扔）。
 */
export function applyParamOps(entity: Entity, ops: ParamOp[], tuning: TuningService, simNow?: number): UpBridgeResult {
  const view = tuning.viewFor(entity.profile.handle);
  const applied: AppliedOp[] = [];
  const rejected: RejectedOp[] = [];

  const log = (key: string, before: number | string | null, after: number | string, note: string): void => {
    if (simNow === undefined) return;
    entity.varLog.push({ atSim: simNow, hand: 'agent', key, before, after, note });
  };

  for (const op of ops) {
    const meta = view.get(op.param);
    if (!meta) { rejected.push({ param: op.param, reason: '未知变量' }); continue; }
    if (!meta.llmAdjustable) {
      rejected.push({ param: op.param, reason: '该变量不允许大模型调（未标 llmAdjustable）' });
      continue;
    }

    // 文本卡：只认 set；值须在她自己的候选集（freeText 放宽）。写入文本池 entity.vars。
    if (meta.kind === 'enum') {
      if (op.kind !== 'set') {
        rejected.push({ param: op.param, reason: '文本卡只接受 set 操作' });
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
      const note = `设值「${beforeV}」→「${v}」`;
      applied.push({ param: op.param, before: beforeV, after: v, note });
      log(op.param, beforeV, v, note);
      continue;
    }

    if (op.kind === 'set') {
      rejected.push({ param: op.param, reason: 'set 只用于文本卡' });
      continue;
    }
    if (meta.kind !== 'cumulative') {
      rejected.push({ param: op.param, reason: '该变量不允许大模型调（非累积型）' });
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
    log(op.param, before, after, note);
  }

  return { applied, rejected };
}

/** 某变量对 agent 开放的操作闭集（供 Var agent 的 tool schema 与编辑器预览）。 */
export interface UpBridgeOption {
  param: string;
  /** 增量档名（如 小/中/大）。文本卡为空。 */
  levels: string[];
  /** 状态档名（如 爆棚/偏高/中性/偏低/扫地）。文本卡为空。 */
  anchors: string[];
  /** 文本卡：set 的候选值（freeText 时仅作提示）。 */
  setValues?: string[];
  /** 文本卡：是否允许自由填。 */
  freeText?: boolean;
}

/** 列出某角色视图里所有「大模型可调」的变量及其操作闭集（数值卡=档位；文本卡=set 候选值）。 */
export function upBridgeOptions(view: VariableView): UpBridgeOption[] {
  const numeric = view
    .cumulative()
    .filter((m) => m.llmAdjustable)
    .map((m) => ({
      param: m.key,
      levels: Object.keys(m.amplitudeLadder ?? {}),
      anchors: Object.keys(m.stateAnchors ?? {}),
    }));
  const enums = view
    .enums()
    .filter((m) => m.llmAdjustable)
    .map((m) => ({
      param: m.key,
      levels: [],
      anchors: [],
      setValues: m.values ?? [],
      freeText: m.freeText === true,
    }));
  return [...numeric, ...enums];
}
