import type { CalendarConfig } from '@socialsim/shared';

/**
 * 当前世界的历法配置（换皮式，shared/calendar.ts 的换算入参）。
 * 模拟器一次只驱动一个世界：主循环每 tick 随活动世界元数据刷新（作者改历法热生效），
 * 全部提示词侧的日期格式化（fmtSimTime / fmtSimDateTime / 生活线渲染）与
 * 日期解析（parseSimDate）从这里取——LLM 看到什么历法，就按什么历法回填。
 */
let current: CalendarConfig | undefined;

export function setWorldCalendar(cal: CalendarConfig | undefined): void {
  current = cal;
}

export function worldCalendar(): CalendarConfig | undefined {
  return current;
}
