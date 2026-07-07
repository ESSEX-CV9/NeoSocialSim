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
  /** 运行现值；实体尚未初始化该参数时为 null。 */
  value: number | null;
  range: [number, number];
  /** cumulative=累积型（可手改）/ derived=派生型（值由公式算出，不可直接改）。 */
  kind: 'cumulative' | 'derived';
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
  value: number;
}

export interface NpcParamSetResponse {
  ok: boolean;
  /** 实际写入值（夹取到参数范围后）。 */
  value?: number;
  error?: string;
}
