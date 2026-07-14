import type { AmbientActivity } from '@socialsim/shared';

/**
 * 氛围人口册条目（docs/m5-ambient-population.md）：皮 + 一句话人设 + 露脸记账，
 * 无情绪/关系/活动/FSM，不建 npc-state 行。存 `data/worlds/<id>/ambient-roster.json`（模拟器单写）。
 * 管两层人口：锚点氛围号（作者经 ambient-anchors.json 声明的常驻面孔，anchor=true）
 * 与长尾氛围号（生成的路人）。防露脸规则：本串去重靠调用方名单、冷却靠 lastUsedAtSim
 * （锚点单独放宽）、防翻脸靠 pro/anti、低曝光优先靠 usedCount 排序。
 */
export interface AmbientEntry {
  /** 社交站账号 id（字符串形态，与 Entity.id 一致）。 */
  userId: string;
  handle: string;
  displayName: string;
  /** 内容语言代码（发帖语言，如 zh/en/ja/ko）。造号时由内容需求传入。 */
  language: string;
  /** 生成时的风格名（观测用，如 厨力二次元 / 英文名型）。锚点号为 'anchor'。 */
  style: string;
  /** 一句话人设（自由文本）。缺失 = 待补写（首次进说话人名单时由批量调用顺手补并回写）。 */
  sketch?: string;
  /** 锚点层标记（作者声明的常驻面孔）。缺省按 false（长尾）。 */
  anchor?: boolean;
  /** 来源氛围号名单 id（从名单抽名字产出的号带此标记，观测用；docs/m5-ambient-name-lists.md）。 */
  list?: string;
  /** 活跃档（挑说话人名单时校验时段合理性）。缺省 = 全天。 */
  activity?: AmbientActivity;
  /** 累计发帖次数（低曝光优先的主排序键 + 观测）。 */
  usedCount: number;
  /** 上次发帖模拟时刻（ms）；冷却闸按它 + tuning `ambient.reuseIntervalSimMin`（锚点用 anchorReuseIntervalSimMin）。新号为 0。 */
  lastUsedAtSim: number;
  /** 表过态支持的派系（防翻脸：之后不许支持其对家）。 */
  pro: string[];
  /** 表过态踩过的派系（防翻脸：之后不许支持它）。 */
  anti: string[];
  /** 最近发言摘录（滚动，条数封顶 tuning `ambient.historyCap`）：下次代写喂回，保口吻连贯。缺省按空。 */
  history?: string[];
}

export interface AmbientRosterFile {
  entries: AmbientEntry[];
  /** 氛围号名单消耗账本：名单 id → 已抽走的名字（英文拼法小写）。重启不重抽；老文件无此键按空。 */
  listConsumed?: Record<string, string[]>;
}
