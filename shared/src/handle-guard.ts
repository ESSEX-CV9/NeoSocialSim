/**
 * 账号 handle（@ID）的格式与"暴露虚拟身份"命名守卫——单一真相源，server 建号与模拟器身份生成器共用。
 * 生成器造出的 handle 必须自检过这两关，否则会被服务端 `POST /api/admin/users` 拒（见 docs/m5-real-usage-contract.md）。
 *
 * 取高精度模式，避免误杀 blink182 / john_k 这类拟真名；模式可在此增删。
 * 系统化的"通用 stem + 序号/字母枚举"无法从单个 handle 可靠区分于真实名，建号方须自负其责。
 */

/** handle 合法格式：ASCII 字母/数字/下划线，2–20 位。 */
export const HANDLE_REGEX = /^[a-zA-Z0-9_]{2,20}$/;

const BOT_HANDLE_PATTERNS: RegExp[] = [
  /sim[_-]/i, // sim_xxx
  /[_-]amb([_-]|$)/i, // xxx_amb / xxx_amb_1
  /bot/i, // 任意位置含 bot
  /npc/i, // 任意位置含 npc
  /^(user|users|acct|account|test|temp|guest|npc|amb|sim)\d+$/i, // 通用 stem + 序号枚举
];

/** 是否像暴露虚拟身份的命名（代理建号一律拒绝）。 */
export function looksLikeBotHandle(handle: string): boolean {
  return BOT_HANDLE_PATTERNS.some((re) => re.test(handle));
}
