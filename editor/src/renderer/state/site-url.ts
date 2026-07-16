/**
 * 社交站（玩家看到的网站）在哪 —— 单点判定。
 *
 * 「后端托管前端」开着时网站就在后端端口上（打包正路，缺省），关掉时才在 Vite 端口上。
 * 这个判断以前只写在控制中心里，真人玩家面板的「进去玩」另走编辑器后端的 SOCIALSIM_WEB_URL——
 * 而那个环境变量是 fork 后端那一刻烘死的、且写死取 Vite 端口，于是缺省配置下「进去玩」必然
 * 打到没人监听的 5173。故收在这里：renderer 每次现取配置算，托管开关一拨就跟着变，
 * 不存在"后端 env 过期"这一类问题。
 */

/** 网站端口：托管开着 = 后端端口；关着 = Vite 端口。 */
export function sitePortOf(cfg: { ports: { server: number; client: number }; serveClientFromBackend: boolean }): number {
  return cfg.serveClientFromBackend ? cfg.ports.server : cfg.ports.client;
}

/** 现取配置算网站根地址（用于开外链，总是最新）。 */
export async function currentSiteOrigin(): Promise<string> {
  const cfg = await window.host.getConfig();
  return `http://localhost:${sitePortOf(cfg)}`;
}
