// 发布打包（M5-6 · Velopack，设计见 docs/m5-app-update.md）：
//   dist-app（build-portable 组装的干净产物）→ vpk pack → dist-release/（挂 GitHub Release 的资产）。
// 差量基底：pack 前先从 GitHub 拉上一版 full 包（首个发布/离线拉不到则只出全量，不阻塞）。
// 前置：npm run build:app（组装 dist-app）+ dotnet 全局工具 vpk（dotnet tool install -g vpk）。
// 发布：GitHub 上建 Release（tag v<版本>），把 dist-release/ 里的资产全部拖上去。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const version = JSON.parse(readFileSync(resolve(root, 'editor/package.json'), 'utf-8')).version;
const packDir = resolve(root, 'dist-app');
const outDir = resolve(root, 'dist-release');
const REPO_URL = 'https://github.com/ESSEX-CV9/NeoSocialSim';

if (!existsSync(resolve(packDir, 'SocialSim Studio.exe'))) {
  console.error('✗ 缺 dist-app 产物——先跑：npm run build:app');
  process.exit(1);
}
// dist-app/data 是运行产生的数据（跑过 App 才有），绝不能进发布包。
if (existsSync(resolve(packDir, 'data'))) {
  console.error('✗ dist-app/data 存在（这份产物跑过 App）。先重新组装干净产物：node scripts/build-portable.mjs');
  process.exit(1);
}

// 输出目录每次清空重建：残留同版本旧产物会让 vpk 拒绝重打；差量基底靠下面的 download github 现拉。
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const vpk = (args) => execFileSync('vpk', args, { stdio: 'inherit', cwd: root });

try {
  vpk(['download', 'github', '--repoUrl', REPO_URL, '--outputDir', outDir]);
} catch {
  console.warn('⚠ 没拉到上一版 full 包（首个发布或离线）——本次只出全量、无差量包。');
}

vpk([
  'pack',
  '--packId', 'SocialSimStudio',
  '--packTitle', 'SocialSim Studio',
  '--packVersion', version,
  '--packDir', packDir,
  '--mainExe', 'SocialSim Studio.exe',
  '--icon', resolve(root, 'editor/build/icon.ico'), // Setup.exe 与快捷方式图标
  '--outputDir', outDir,
]);

console.log(`\n✓ 发布产物已生成：dist-release/（v${version}）`);
console.log('  去 GitHub 建 Release（tag v' + version + '），把 dist-release/ 全部文件作为资产上传：');
console.log('  Portable.zip（手动下载用）+ full/delta .nupkg + releases.win.json + RELEASES + assets.win.json + Setup.exe（可选）');
