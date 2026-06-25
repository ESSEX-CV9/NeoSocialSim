/**
 * 派系对立表（世界数据，非 tuning）：哪些 faction 互为对家，决定「谁的帖戳到谁」=撕逼火星。
 *
 * 移植自 sim-lab 写死在 fixtures/cast.ts 的 FACTION_RIVALS——现改为**世界级配置**
 * `data/worlds/<id>/rivals.json`（形态 `Record<faction, rivalFactions[]>`），由 loader 读入后注入。
 * 缺省（无文件）= 空表，世界照常运转，只是无基于对立阵营的敌意升级。单一沙盒 runner 故用模块级单例。
 */

let rivals: Record<string, string[]> = {};

/** loader 读 rivals.json 后注入当前世界的对立表。 */
export function setRivals(map: Record<string, string[]> | null | undefined): void {
  rivals = map ?? {};
}

/** scene 是否与 factions 里任一互为对家。 */
export function isRivalScene(scene: string | undefined, factions: string[]): boolean {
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
