# 教程站

给作者看的上手手册：按顺序读下来建好一个能自己跑的世界，每章配一个可点击的编辑器界面复刻。

**线上地址**：`https://essex-cv9.github.io/NeoSocialSim/tutorial/`
（GitHub Pages，Settings → Pages → Deploy from a branch → main → `/ (root)`；仓库根的 `.nojekyll` 关掉 Jekyll 处理。）

## 为什么是这个形态

- **纯静态、无构建**：`git push` 即发布，没有 CI、没有产物目录。页面是手写 HTML + CSS + 传统 `<script>`（不用 ES module），所以直接双击 `zh/index.html` 从硬盘打开也能看。
- **不搬真组件、自己复刻**：真面板绑着后端 fetch、跨面板 store、Electron IPC，搬进静态页要全 mock，且编辑器一改教程就腐坏。复刻件只依赖同一套设计令牌，长得一样、稳定、能单独演示某一个状态。
- **jsDelivr 走不通**：它对 `.html` 返回 `Content-Type: text/plain` + `nosniff`（有意防止被当免费托管），浏览器只显示源码不渲染。Statically 同样。所以用 GitHub Pages。

## 结构

```
index.html              落地页，按浏览器语言跳进某个语言目录
assets/
  theme.css             设计令牌（从 ui/src/theme.css 同步，勿直接改）
  tutorial.css          教程站排版 + 复刻面板样式
  theme-init.js         首绘前定主题，防深色闪白（<head> 里同步跑）
  i18n.js               i18n 机制（只有机制，没有文案）
  i18n.zh.js            中文文案表（外壳 + 章节标题 + 复刻面板界面文字）
  chapters.js           章节表（结构；文案走 i18n）
  icons.js              内联 SVG 图标（编辑器用的 remixicon 字体包这里引不了）
  tutorial.js           外壳：页头、侧栏目录、阅读进度、上下章、主题/语言切换
  panels.js             复刻面板
zh/                     中文章节正文（序 + 7 章 + advanced/ 5 篇）
```

## 改令牌

别直接改 `assets/theme.css`——它是拷贝。改 `ui/src/theme.css`，然后：

```bash
npm run sync:tutorial              # 同步
node scripts/sync-tutorial-theme.mjs --check   # 只查是否过期（过期退码 1）
```

## 加一章

1. `assets/chapters.js` 的 `MAIN` 或 `ADVANCED` 里加一行；
2. `assets/i18n.zh.js` 里补 `ch.<key>.title` / `ch.<key>.desc`；
3. 照着已有章节抄一个 html，`<body data-chapter="<key>">`。

侧栏、上下章、进度都是从章节表渲染的，不用碰别的页面。

## 加一门语言

1. 抄 `assets/i18n.zh.js` → `assets/i18n.en.js` 逐条翻译；
2. `assets/i18n.js` 的 `LOCALES` 里放开那一行；
3. `zh/` 整份翻到 `en/`，页面里把 `i18n.zh.js` 换成 `i18n.en.js`。

语言由 URL 路径段决定（`/zh/03-lore.html`），不猜浏览器、不硬编码。缺键会先回退默认语言，再缺就把键原样显示出来——漏翻一眼看得见。

## 加一个复刻面板

`assets/panels.js` 的 `PANELS` 注册表里加一个 `function(el, opts)`，用 `shell({rail, cols})` 搭外框。页面里 `<div data-replica="名字" data-opts='{"empty":true}'></div>`。

界面文字一律走 `t('rp.*')`，跟章节正文一样可翻译。

## 自检

没有构建步骤，所以靠真浏览器加载。本地起个静态服务：

```bash
cd tutorial && python -m http.server 8899
```

然后逐页看控制台有没有报错。仓库里的 Electron 就是 Chromium，可以拿来跑离屏检查（注意本终端环境全局有 `ELECTRON_RUN_AS_NODE`，要 `env -u` 剥掉）。要查的几项：控制台报错、`[data-replica]` 有没有渲染出来、有没有漏翻的键原样显示、页面有没有横向溢出。
