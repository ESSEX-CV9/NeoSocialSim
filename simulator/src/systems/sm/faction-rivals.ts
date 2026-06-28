/**
 * 派系对立表（世界数据，非 tuning 系数）：哪些 faction 互为对家，决定「谁的帖戳到谁」。
 * 忠实移植自 sim-lab `fixtures/cast.ts`。属世界级注册表——StateMachineSystem 优先取世界 tuning 的
 * `factionRivals` override，缺省用此默认（含 sim-lab 验证用的 AI 党争 + 二游旧用例）。
 */

export type FactionRivals = Record<string, string[]>;

export const DEFAULT_FACTION_RIVALS: FactionRivals = {
  本地AI: ['在线AI'],
  在线AI: ['本地AI'],
  原神: ['鸣潮', '明日方舟'],
  鸣潮: ['原神', '明日方舟'],
  明日方舟: ['原神', '鸣潮'],
};

/** scene 是否与 factions 里任一互为对家。 */
export function isRivalScene(scene: string | undefined, factions: string[], rivals: FactionRivals): boolean {
  if (!scene) return false;
  for (const f of factions) {
    if (rivals[f]?.includes(scene)) return true;
  }
  return false;
}

/** factions 是否含 scene（同阵营）。 */
export function isSameScene(scene: string | undefined, factions: string[]): boolean {
  return scene !== undefined && factions.includes(scene);
}
