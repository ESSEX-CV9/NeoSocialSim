// 把 server / simulator 两个后端各打包成自包含 ESM bundle（M5-6 打包·步骤 1）。
//
// 口径与 editor 的 electron.vite externalizeDepsPlugin({exclude:['@socialsim/shared']}) 一致：
//   · 外部化全部 node_modules 依赖（含原生 better-sqlite3、Fastify 生态的静态资源/worker 线程）——
//     它们随包发一份 node_modules，不硬塞进单文件（swagger-ui 静态资源、pino worker 塞不进）。
//   · 只把第一方源码 @socialsim/*（shared 是纯 TS 源码工作区）内联编译进 bundle。
//
// 产出：server/dist/server.bundle.mjs、simulator/dist/simulator.bundle.mjs。
// dev 不受影响（dev 仍走 tsx）；本 bundle 供打包形态 utilityProcess.fork 运行（步骤 2）。
// 先用系统 node 直接跑 bundle 即可验证其自洽（步骤 1 验收）。

import { build } from 'esbuild';
import { resolve, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** onResolve 插件：裸模块标外部（node builtins + node_modules），第一方源码/相对/绝对路径放行内联。 */
const externalizeNodeModules = {
  name: 'externalize-node-modules',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point') return null; // 入口自身
      const p = args.path;
      if (p.startsWith('.') || isAbsolute(p)) return null; // 相对/绝对（含 Windows 盘符）：正常解析
      if (p.startsWith('@socialsim/')) return null; // 第一方源码工作区：内联编译
      return { path: p, external: true }; // 裸模块（node builtins + node_modules）：外部化
    });
  },
};

/** ESM 输出里 require/__dirname/__filename 不存在；某些被内联代码可能用到，banner 垫回。 */
const esmShimBanner = [
  "import { createRequire as __socialsimCreateRequire } from 'node:module';",
  "import { fileURLToPath as __socialsimFileURLToPath } from 'node:url';",
  "import { dirname as __socialsimDirname } from 'node:path';",
  'const require = __socialsimCreateRequire(import.meta.url);',
  'const __filename = __socialsimFileURLToPath(import.meta.url);',
  'const __dirname = __socialsimDirname(__filename);',
].join('\n');

const targets = [
  {
    name: 'server',
    entry: 'server/src/index.ts',
    outfile: 'server/dist/server.bundle.mjs',
    // 源码里用 `new URL('./x', import.meta.url)` 读的随源资产：bundle 的 import.meta.url 落在 dist，
    // 故须把资产拷到 bundle 同级。（其余文件读取都走 config.dataDir，运行时目录，不在此列。）
    assets: [{ from: 'server/src/core/openapi/components.generated.json', to: 'components.generated.json' }],
  },
  { name: 'simulator', entry: 'simulator/src/index.ts', outfile: 'simulator/dist/simulator.bundle.mjs', assets: [] },
];

for (const t of targets) {
  await build({
    entryPoints: [resolve(root, t.entry)],
    outfile: resolve(root, t.outfile),
    bundle: true,
    platform: 'node',
    format: 'esm', // 服务入口用顶层 await（server/index.ts），必须 ESM
    target: 'node20',
    sourcemap: true,
    banner: { js: esmShimBanner },
    plugins: [externalizeNodeModules],
    logLevel: 'info',
  });
  const outDir = dirname(resolve(root, t.outfile));
  for (const a of t.assets) {
    mkdirSync(dirname(resolve(outDir, a.to)), { recursive: true });
    copyFileSync(resolve(root, a.from), resolve(outDir, a.to));
  }
  console.log(`✓ bundled ${t.name} → ${t.outfile}${t.assets.length ? ` (+${t.assets.length} asset)` : ''}`);
}
