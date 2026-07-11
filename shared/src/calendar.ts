import type { CalendarConfig } from './types/world.js';

/**
 * 自定义历法换算（换皮式，设计见 CalendarConfig 注释）：时间骨架保持公历，
 * 这里只做**显示层**的年份偏移 / 纪元名 / 月份名替换，以及反向的"世界年份 → 公历年份"
 * （模拟器解析 LLM 回填的日期参数用）。前端、模拟器共用一份换算，杜绝两套口径。
 * 时间戳一律为模拟时间（unix 毫秒），按本地时区拆年月日——与全站既有显示口径一致。
 */

/** 有任一自定义字段生效即"自定义历法"（label 只是名字，不算）。 */
export function isCustomCalendar(cal?: CalendarConfig): boolean {
  if (!cal) return false;
  return (cal.yearOffset !== undefined && cal.yearOffset !== 0) || !!cal.eraName || validMonthNames(cal) !== null;
}

/** 月份名表：恰好 12 项才生效，否则视为未配置。 */
function validMonthNames(cal?: CalendarConfig): string[] | null {
  return cal?.monthNames?.length === 12 ? cal.monthNames : null;
}

/** 公历年份 → 世界年份。 */
export function worldYearOf(gregorianYear: number, cal?: CalendarConfig): number {
  return gregorianYear - (cal?.yearOffset ?? 0);
}

/** 世界年份 → 公历年份（解析 LLM/用户输入的世界日期用）。 */
export function gregorianYearOf(worldYear: number, cal?: CalendarConfig): number {
  return worldYear + (cal?.yearOffset ?? 0);
}

export interface WorldDateParts {
  /** 纪元名（未配置为空串）。 */
  era: string;
  /** 世界年份（已按 yearOffset 换算）。 */
  year: number;
  /** 月 1..12。 */
  month: number;
  /** 自定义月份名；未配置为 null（调用方用数字月）。 */
  monthLabel: string | null;
  day: number;
}

export function worldDateParts(ms: number, cal?: CalendarConfig): WorldDateParts {
  const d = new Date(ms);
  const names = validMonthNames(cal);
  const month = d.getMonth() + 1;
  return {
    era: cal?.eraName ?? '',
    year: worldYearOf(d.getFullYear(), cal),
    month,
    monthLabel: names ? (names[month - 1] ?? null) : null,
    day: d.getDate(),
  };
}

/** 完整日期，中式："天元342年杏月15日"；无自定义字段时 "2026年3月15日"。 */
export function formatWorldDate(ms: number, cal?: CalendarConfig): string {
  const p = worldDateParts(ms, cal);
  return `${p.era}${p.year}年${p.monthLabel ?? `${p.month}月`}${p.day}日`;
}

/** 紧凑日期（月份保持数字，供解析回读）："天元342-03-15"；无自定义时 "2026-03-15"。 */
export function formatWorldDateCompact(ms: number, cal?: CalendarConfig): string {
  const p = worldDateParts(ms, cal);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.era}${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 紧凑日期时间："天元342-03-15 20:15"。 */
export function formatWorldDateTimeCompact(ms: number, cal?: CalendarConfig): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${formatWorldDateCompact(ms, cal)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 月-日 短形："杏月15日"；无月份名时 "3-15"。 */
export function formatWorldMonthDay(ms: number, cal?: CalendarConfig): string {
  const p = worldDateParts(ms, cal);
  return p.monthLabel ? `${p.monthLabel}${p.day}日` : `${p.month}-${p.day}`;
}

/** 年-月（加入时间/认证时间这类粗粒度）："天元342年杏月"；无自定义时 "2026年3月"。 */
export function formatWorldYearMonth(ms: number, cal?: CalendarConfig): string {
  const p = worldDateParts(ms, cal);
  return `${p.era}${p.year}年${p.monthLabel ?? `${p.month}月`}`;
}
