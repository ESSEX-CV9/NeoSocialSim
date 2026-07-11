import type { CalendarConfig } from '@socialsim/shared';
import { useWorld } from './WorldContext';

/**
 * 当前世界的历法配置（换皮式，shared/calendar.ts 的换算入参）。
 * 各绝对日期显示点：isCustomCalendar(cal) 为真时用 formatWorldDate 系列渲染世界历法，
 * 否则保持各自原有的 locale 格式（公历世界零观感变化）。相对时间（"3 小时前"）与历法无关不经此。
 */
export function useCalendar(): CalendarConfig | undefined {
  return useWorld().world?.meta.calendar;
}
