// 组装「便携免安装版」文件夹（M5-6 打包·步骤 4）。
//
// 便携绿色软件：一个文件夹，拷到哪跑到哪，data 写在文件夹内，删文件夹即卸载，不碰 AppData/注册表。
// 直接拿 Electron 运行时 + 我们的产物手工拼装（比 electron-builder 更贴合便携形态，且免其网络下载与
// monorepo node_modules 收集的坑）。electron.exe 不带脚本参数启动即自动加载 resources/app → app.isPackaged=true。
//
// 产物布局（与 editor/src/main/paths.ts 的 packaged 分支一一对应）：
//   dist-app/
//     SocialSim Studio.exe        ← electron.exe 改名
//     <electron 运行时若干>
//     data/                        ← 首次运行由 seed-data 铺出（此处不放，运行时生成）
//     resources/
//       app/                       ← editor 产物（out/ + package.json），electron 自动加载
//       server/dist, simulator/dist, client/dist
//       editor/native-abi/electron ← Electron ABI 原生模块
//       seed-data/{global-config,global-pools}
//       node_modules/              ← 三后端 bundle 外部化依赖的运行时（过滤掉 dev-only 重目录）
//   三后端 bundle（resources/*/dist）与编辑器后端（resources/app/out/main）向上找 node_modules 都落到
//   resources/node_modules，单份即可。
//
// 前置（本脚本只组装，不替你构建；缺产物会报错给出命令）：
//   npm run build:services · npm run build:native:electron · npm run build -w client · npm run build -w @socialsim/editor

import { cpSync, mkdirSync, rmSync, existsSync, copyFileSync, renameSync, readFileSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const out = resolve(root, 'dist-app');
const res = join(out, 'resources');
const electronDist = resolve(root, 'node_modules/electron/dist');

const prereqs = [
  ['server/dist/server.bundle.mjs', 'npm run build:services'],
  ['simulator/dist/simulator.bundle.mjs', 'npm run build:services'],
  ['editor/native-abi/electron/better_sqlite3.node', 'npm run build:native:electron'],
  ['client/dist/index.html', 'npm run build -w client'],
  ['editor/out/main/index.js', 'npm run build -w @socialsim/editor'],
  ['node_modules/electron/dist/electron.exe', 'npm install'],
];
for (const [p, cmd] of prereqs) {
  if (!existsSync(resolve(root, p))) {
    console.error(`✗ 缺产物 ${p} —— 先跑：${cmd}`);
    process.exit(1);
  }
}

// node_modules 过滤：跳过打包不需要的 dev/构建/渲染层依赖（渲染层已 bundle 进 out/renderer）。
// 顶层名（含作用域根）命中即整棵跳过。宁可多带（correctness），只剔明显的大件。
const NM_SKIP = new Set([
  'electron', '@electron', '.bin', '.cache', '.package-lock.json',
  'esbuild', '@esbuild', 'vite', 'rollup', '@rollup', 'tsx', 'typescript', '@types',
  'electron-vite', 'electron-builder', 'app-builder-bin', '@vitejs', '@tailwindcss', 'tailwindcss',
  'dockview', 'dockview-core', 'dockview-react', 'react', 'react-dom', 'remixicon', 'prismjs',
  'react-markdown', 'react-simple-code-editor', '@socialsim',
]);
const nmRoot = resolve(root, 'node_modules');
function nmFilter(src) {
  const rel = relative(nmRoot, src);
  if (rel === '') return true;
  const parts = rel.split(sep);
  // 顶层目录名（或作用域 @x/pkg 的作用域名）在 skip 集里则整棵跳过。
  if (NM_SKIP.has(parts[0])) return false;
  if (parts[0].startsWith('@') && parts.length >= 2 && NM_SKIP.has(`${parts[0]}/${parts[1]}`)) return false;
  return true;
}

console.log('清理旧产物…');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log('复制 Electron 运行时…');
cpSync(electronDist, out, { recursive: true });
renameSync(join(out, 'electron.exe'), join(out, 'SocialSim Studio.exe'));
rmSync(join(res, 'default_app.asar'), { force: true }); // 换成我们自己的 resources/app

console.log('写入 exe 图标与版本戳（rcedit）…');
// 版本戳：不写的话 exe 会保留 Electron 运行时自己的版本资源（文件属性/任务管理器里显示
// 「Electron 33.x」而不是本程序），因为这个 exe 本来就是 electron.exe 改名来的。
const { version: appVersion } = JSON.parse(readFileSync(resolve(root, 'editor/package.json'), 'utf8'));
// Windows 版本资源要求四段 x.x.x.x；package.json 是三段语义化版本，补一段 0。
const fileVersion = `${appVersion.split('-')[0]}.0`;
const { rcedit } = await import('rcedit');
await rcedit(join(out, 'SocialSim Studio.exe'), {
  icon: resolve(root, 'editor/build/icon.ico'),
  'file-version': fileVersion,
  'product-version': appVersion,
  'version-string': {
    FileDescription: 'SocialSim Studio',
    ProductName: 'SocialSim Studio',
    CompanyName: 'SocialSim',
    LegalCopyright: `Copyright © ${new Date().getFullYear()} SocialSim · AGPL-3.0`,
    OriginalFilename: 'SocialSim Studio.exe',
    InternalName: 'SocialSim Studio',
  },
});

console.log('放入 editor 产物（resources/app）…');
const appDir = join(res, 'app');
mkdirSync(appDir, { recursive: true });
cpSync(resolve(root, 'editor/out'), join(appDir, 'out'), { recursive: true });
cpSync(resolve(root, 'editor/build'), join(appDir, 'build'), { recursive: true }); // 图标（窗口 icon 引用 build/icon.ico）
copyFileSync(resolve(root, 'editor/package.json'), join(appDir, 'package.json'));

console.log('放入三后端 bundle / 前端 / 原生模块 / 种子数据…');
cpSync(resolve(root, 'server/dist'), join(res, 'server/dist'), { recursive: true });
cpSync(resolve(root, 'simulator/dist'), join(res, 'simulator/dist'), { recursive: true });
cpSync(resolve(root, 'client/dist'), join(res, 'client/dist'), { recursive: true });
cpSync(resolve(root, 'editor/native-abi/electron'), join(res, 'editor/native-abi/electron'), { recursive: true });
cpSync(resolve(root, 'data/global-config'), join(res, 'seed-data/global-config'), { recursive: true });
cpSync(resolve(root, 'data/global-pools'), join(res, 'seed-data/global-pools'), { recursive: true });

console.log('复制运行时 node_modules（过滤 dev/渲染层依赖）…');
cpSync(nmRoot, join(res, 'node_modules'), { recursive: true, filter: nmFilter });

// 把 Electron ABI 原生模块预置到 node_modules 加载点，省首启一次拷贝（paths/native-abi 也会在启动时对齐）。
const liveNative = join(res, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node');
if (existsSync(join(res, 'node_modules/better-sqlite3'))) {
  mkdirSync(join(res, 'node_modules/better-sqlite3/build/Release'), { recursive: true });
  copyFileSync(join(res, 'editor/native-abi/electron/better_sqlite3.node'), liveNative);
}

console.log(`\n✓ 便携版已组装：${out}`);
console.log('  运行「SocialSim Studio.exe」——主页起服务、data 写在该文件夹内。');
