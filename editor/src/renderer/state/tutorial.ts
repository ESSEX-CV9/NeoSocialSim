/**
 * 教程手册的地址 —— 单点。
 *
 * 手册是仓库里的静态站（tutorial/），由 GitHub Pages 直接发布，所以永远是最新的一版，
 * 不随 App 版本走。入口有两处：顶栏那个常驻的问号（整本），世界总览进度清单每项旁边的
 * 「看教程」（跳到讲这一步的那一章）。两处都从这里取地址。
 */

const BASE = 'https://essex-cv9.github.io/NeoSocialSim/tutorial';

/** 手册回落用的语言（手册一定有这一门）。 */
const FALLBACK = 'zh';
/** 手册已翻译的语言。加了新语言目录（如 tutorial/en/）就在这里登记。 */
const TRANSLATED: readonly string[] = [FALLBACK];

/** 编辑器语言 → 手册语言目录；手册还没这门语言就回落中文（有总比 404 强）。 */
function localeSeg(locale: string): string {
  const want = locale.startsWith('en') ? 'en' : 'zh';
  return TRANSLATED.includes(want) ? want : FALLBACK;
}

/**
 * 手册某一页的地址。
 * page 是章节文件名（如 'npc.html'、'advanced/topics.html'）；缺省 = 手册首页。
 * 章节文件名不带序号，所以手册那边调整章节顺序不会让这些链接失效。
 */
export function tutorialUrl(locale: string, page = 'index.html'): string {
  return `${BASE}/${localeSeg(locale)}/${page}`;
}

/** 用系统浏览器打开手册（主进程只放行 http/https）。 */
export function openTutorial(locale: string, page?: string): void {
  void window.editor.openExternal(tutorialUrl(locale, page));
}

/**
 * 世界总览进度清单的每一项，对应手册的哪一章。
 * 键与 OverviewPanel 的 Check.key 一一对应；没列的项就不显示「看教程」。
 */
export const TUTORIAL_FOR_CHECK: Record<string, string> = {
  world: 'world.html',
  lore: 'lore.html',
  npc: 'npc.html',
  pools: 'pools.html',
  params: 'variables.html',
  sim: 'run.html',
};
