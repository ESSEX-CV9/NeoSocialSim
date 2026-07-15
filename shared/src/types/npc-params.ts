/**
 * NPC 参数现值契约（模拟器控制口 /npc-params 与编辑器 NPC 设计器数值页共用）。
 * 运行时状态参数（参数引擎注册表，值在 npc-state.db）+ 性格细项（双轴派生、档案可覆盖）。
 * 写入走单写者原则：编辑器经控制口请模拟器改，模拟器不在跑则只读。
 */

/** 一个状态参数的现值与元信息（参数注册表 + 实体运行值）。 */
export interface NpcParamValue {
  /** 稳定键（params.json 的键）。 */
  name: string;
  displayName: string;
  /** 运行现值；实体尚未初始化该参数时为 null。枚举型为文本值。 */
  value: number | string | null;
  /** 数值范围（枚举型给 [0,0] 占位）。 */
  range: [number, number];
  /** cumulative=累积型（可手改）/ derived=派生型（公式现算，不可直接改）/ enum=枚举型（文本档，docs/m5-enum-params.md）。 */
  kind: 'cumulative' | 'derived' | 'enum';
  /** 枚举型的候选值（面板画下拉）。 */
  values?: string[];
  llmAdjustable: boolean;
}

/** 一个性格细项的派生基线与生效值（effective 含档案覆盖）。 */
export interface NpcTraitValue {
  key: string;
  /** 纯双轴派生值（不含覆盖）。 */
  base: number;
  /** 生效值（含 personaOverrides 覆盖）。 */
  effective: number;
}

export interface NpcParamsResponse {
  handle: string;
  params: NpcParamValue[];
  traits: NpcTraitValue[];
}

export interface NpcParamSetRequest {
  handle: string;
  name: string;
  /** 数值参数为数字；枚举参数为文本值（须在候选集内，除非该参数开了自由填）。 */
  value: number | string;
}

export interface NpcParamSetResponse {
  ok: boolean;
  /** 实际写入值（数值夹取到参数范围后；枚举为写入的文本值）。 */
  value?: number | string;
  error?: string;
}
