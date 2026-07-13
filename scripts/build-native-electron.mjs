// 生成「两份 better-sqlite3 二进制」供运行模式切换即换（M5-6 打包·步骤 2）。
//
// 背景：dev（tsx/系统 node，MODULE_VERSION 127）与 打包正常模式（utilityProcess/Electron 内置 node，
//   MODULE_VERSION 130）是两种 ABI，同一份 .node 只认一种。做法 = 预存两份，切模式时把对应那份拷到
//   node_modules 就位（见 editor/src/main/native-abi.ts）。
//
// 本脚本把两份都产到 editor/native-abi/：
//   · node/better_sqlite3.node     —— 系统 node ABI（dev 默认用；直接取 npm install 装好的那份）
//   · electron/better_sqlite3.node —— Electron ABI（正常模式用；prebuild-install 拉官方 electron 预编译）
// 产完把系统 ABI 那份还原回 node_modules，使默认（dev）不受影响。
//
// 何时跑：需要在 dev 目录里验「正常模式」前跑一次；或打包（步骤 4）前跑。
// 前置：**先停掉所有后端服务**（server/simulator/编辑器后端把 .node 载入内存会锁文件，重建期 EBUSY）。
//       拉预编译需能访问 GitHub releases——如需代理，设 HTTPS_PROXY 环境变量后再跑。

import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const electronVersion = require(resolve(root, 'node_modules/electron/package.json')).version;

const moduleDir = resolve(root, 'node_modules/better-sqlite3');
const livePath = resolve(moduleDir, 'build/Release/better_sqlite3.node');
const prebuildInstall = resolve(root, 'node_modules/prebuild-install/bin.js');
const stashDir = resolve(root, 'editor/native-abi');
const nodeStash = resolve(stashDir, 'node/better_sqlite3.node');
const electronStash = resolve(stashDir, 'electron/better_sqlite3.node');

if (!existsSync(livePath)) {
  console.error(`✗ 找不到 better-sqlite3 二进制：${livePath}（先 npm install）`);
  process.exit(1);
}

mkdirSync(dirname(nodeStash), { recursive: true });
mkdirSync(dirname(electronStash), { recursive: true });

/** 带重试的拷贝——绕开 Windows 上刚释放句柄的短暂 EBUSY 锁。 */
function copyWithRetry(src, dst, tries = 10) {
  for (let i = 0; i < tries; i++) {
    try {
      copyFileSync(src, dst);
      return;
    } catch (e) {
      if (e.code !== 'EBUSY' || i === tries - 1) throw e;
      const until = Date.now() + 400;
      while (Date.now() < until) {} // 短忙等；此脚本要求先停服，正常无锁
    }
  }
}

// 1) 现在 node_modules 里这份是系统 node ABI（npm install 装的）——先存起来。
copyWithRetry(livePath, nodeStash);
console.log(`✓ 存系统 node ABI → ${nodeStash}`);

// 2) 拉 Electron 预编译（prebuild-install 就地覆盖 build/Release），无需本机编译器。
console.log(`… prebuild-install 拉 Electron ${electronVersion} 预编译（如需代理设 HTTPS_PROXY）`);
const r = spawnSync(process.execPath, [prebuildInstall, '--runtime=electron', `--target=${electronVersion}`, '--arch=x64'], {
  cwd: moduleDir,
  stdio: 'inherit',
  env: process.env,
});
if (r.status !== 0) {
  console.error('✗ prebuild-install 失败（网络/代理？）。系统 ABI 未动，dev 不受影响。');
  process.exit(1);
}

// 3) 把 Electron ABI 那份存起来。
copyWithRetry(livePath, electronStash);
console.log(`✓ 存 Electron ABI → ${electronStash}`);

// 4) 还原系统 node ABI 到 node_modules，使默认（dev/tsx）不受影响。
copyWithRetry(nodeStash, livePath);
console.log('✓ 已把系统 node ABI 还原回 node_modules（dev 默认不受影响）');
console.log('两份二进制就绪：运行模式切换即换。');
