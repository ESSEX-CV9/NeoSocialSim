/** 世界时钟的持久化状态（存于 world.json，加载时恢复为运行中的 SimClock） */
export interface ClockState {
  /** 保存那一刻的模拟时间（unix 毫秒形式） */
  simTimeMs: number;
  /** 流速：1 = 与现实同速，60 = 现实 1 秒过模拟 1 分钟，0 不合法（用 paused 表达暂停） */
  scale: number;
  paused: boolean;
  /** 快照写盘那一刻的真实时间（unix 毫秒）；「后台世界继续流逝」激活时据此补算挂起期间的模拟时间。旧文件无此字段 = 不补。 */
  savedAtRealMs?: number;
}

/**
 * 历法配置（换皮式：时间骨架保持公历——一天 24 小时、一年 12 个月，自定义的只是**显示**）。
 * 全部可选字段缺省 = 按公历显示；任一自定义字段生效即"自定义历法"（见 shared/calendar.ts 助手）。
 */
export interface CalendarConfig {
  /** 历法名称，如 "公历" / "天元历" */
  label: string;
  /** 年份换算：世界年份 = 公历年份 − 此偏移（如 2026 − 1684 = 天元 342 年）。缺省 0。 */
  yearOffset?: number;
  /** 纪元/年号名，显示在年份前（如 "天元"）。 */
  eraName?: string;
  /** 12 个月的自定义显示名（如 ["初阳月", …]；必须恰好 12 项才生效）。 */
  monthNames?: string[];
}

/** 世界级内容分级默认值：safe = 仅全年龄；all = 不过滤（R-18G 由实例配置单独把门） */
export type ContentRating = 'safe' | 'all';

/** 单次搜索可指定的分级（世界设定只是默认值）：r18 = 仅成人内容 */
export type SearchRating = ContentRating | 'r18';

/** 一个世界的元数据，对应 data/worlds/<id>/world.json */
export interface WorldMeta {
  id: string;
  name: string;
  description: string;
  /** 该世界默认界面语言 */
  locale: 'zh-CN' | 'en';
  clock: ClockState;
  calendar: CalendarConfig;
  /** 后台世界继续流逝（缺省关=挂起即冻结）：开启后，世界被切走/服务停机期间的真实时间在下次激活时按流速一次性补上。 */
  backgroundFlow?: boolean;
  /** 媒体搜索内容分级默认值（旧世界缺省按 safe） */
  contentRating: ContentRating;
  /** 创建时的真实时间（unix 毫秒），仅作管理信息，与模拟时间无关 */
  createdAtRealMs: number;
}

/** 世界列表项（含是否为当前活动世界） */
export interface WorldSummary {
  id: string;
  name: string;
  description: string;
  locale: WorldMeta['locale'];
  active: boolean;
  /** 后台世界继续流逝（世界管理页就地开关用） */
  backgroundFlow: boolean;
}

/** GET /api/admin/worlds/active 的响应 */
export interface ActiveWorldInfo {
  meta: WorldMeta;
  /** 此刻的模拟时间（unix 毫秒形式） */
  simTimeMs: number;
}
