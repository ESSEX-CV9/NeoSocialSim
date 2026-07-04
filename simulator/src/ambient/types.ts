/**
 * 纯氛围号（工具账号）：一张皮 + 一个小账本，无情绪/关系/活动/FSM，不建 npc-state 行。
 * 存 `data/worlds/<id>/ambient-roster.json`（生成态，不入 npc-profiles.json）。
 * 账本只为三条管理规则服务（见 docs devlog L5-3b）：本串去重靠调用方名单、冷却靠 lastUsedAtSim、防翻脸靠 pro/anti。
 */
export interface AmbientEntry {
  /** 社交站账号 id（字符串形态，与 Entity.id 一致）。 */
  userId: string;
  handle: string;
  displayName: string;
  /** 生成时的风格名（观测用，如 中文本名 / 二次元 / 中英混）。 */
  style: string;
  /** 累计发帖次数（观测 + 轮换参考）。 */
  usedCount: number;
  /** 上次发帖模拟时刻（ms）；冷却闸按它 + tuning `ambient.reuseIntervalSimMin` 判。新号为 0。 */
  lastUsedAtSim: number;
  /** 表过态支持的派系（防翻脸：之后不许支持其对家）。 */
  pro: string[];
  /** 表过态踩过的派系（防翻脸：之后不许支持它）。 */
  anti: string[];
}

export interface AmbientRosterFile {
  entries: AmbientEntry[];
}
