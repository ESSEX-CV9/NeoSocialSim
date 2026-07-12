/**
 * 编辑器背景图（每世界一张，#11）：拉当前世界背景 meta，铺到 #root 画布层
 * （玻璃面板照旧半透覆盖）。纯编辑器外观。App 在世界切换时调、背景设置改动后也调。
 */

let bust = 0;

/** 按当前世界应用/清除背景图：有则把 --bg-image 铺到 #root（data-editor-bg），无则清掉回落主题画布。 */
export async function applyEditorBackground(backend: string, worldId: string): Promise<void> {
  const root = document.getElementById('root');
  if (!root) return;
  try {
    const r = await fetch(`${backend}/api/background/meta`);
    const has = r.ok ? !!((await r.json()) as { has?: boolean }).has : false;
    if (has) {
      bust++;
      const url = `${backend}/api/background?w=${encodeURIComponent(worldId)}&t=${bust}`;
      document.documentElement.style.setProperty('--bg-image', `url("${url}")`);
      root.setAttribute('data-editor-bg', '1');
    } else {
      document.documentElement.style.removeProperty('--bg-image');
      root.removeAttribute('data-editor-bg');
    }
  } catch {
    /* 后端没起 / 无活动世界：不铺背景 */
  }
}
