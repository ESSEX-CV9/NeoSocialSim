import { app } from 'electron';
import { existsSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';

/**
 * App 的根目录解析（M5-6 打包·步骤 3）。dev 与打包两套布局，所有服务的数据/资源路径经此单点得出。
 *
 * 便携免安装版（用户拍板）：data 放在**程序文件夹内**（exe 同级），拷走即走、删文件夹即卸载，不写 AppData/注册表。
 *   · 打包：exe 在 win-unpacked/ 里；data = win-unpacked/data（可写）；bundle/原生模块/client/种子 data 在 resources/。
 *   · dev ：仓库根即根；data = <repo>/data；bundle/原生模块/client 就在仓库里。
 */
export interface AppRoots {
  /** 便携根（放 data 的文件夹）。 */
  appDir: string;
  /** 世界与实例数据（可写）。注入给三后端的 SOCIALSIM_DATA_DIR。 */
  dataDir: string;
  /** 前端构建产物目录（server 静态托管前端用）。注入 SOCIALSIM_CLIENT_DIR。 */
  clientDir: string;
  /** server/dist、simulator/dist 两个 bundle 的基准目录（packaged 策略用）。 */
  bundleRoot: string;
  /** node_modules 与 editor/native-abi 的基准目录（原生模块 ABI 切换用）。 */
  nativeRoot: string;
  /** studio-config.json 路径（端口/模式等 App 配置）。 */
  configPath: string;
  /** 随包的初始数据（global-config / global-pools），首次运行拷进可写 dataDir；dev 下 null（仓库已就位）。 */
  seedDir: string | null;
}

export function resolveRoots(): AppRoots {
  if (app.isPackaged) {
    // Velopack 布局：真 exe 在 <root>/current/ 里、root 有 Update.exe，更新时 current 整体替换——
    // 可写数据必须放 root 层（跨更新保留，见 docs/m5-app-update.md §3）。非 Velopack 的裸 dist-app
    // （直接跑组装产物）保持 exe 同级。
    const exeDir = dirname(app.getPath('exe'));
    const veloRoot =
      basename(exeDir).toLowerCase() === 'current' && existsSync(join(exeDir, '..', 'Update.exe'))
        ? resolve(exeDir, '..')
        : null;
    const appDir = veloRoot ?? exeDir; // 便携根（放 data 的文件夹）
    const res = process.resourcesPath; // resources/（程序文件，随 current 一起被更新替换）
    const dataDir = join(appDir, 'data');
    return {
      appDir,
      dataDir,
      clientDir: join(res, 'client', 'dist'),
      bundleRoot: res, // resources/server/dist、resources/simulator/dist
      nativeRoot: res, // resources/node_modules、resources/editor/native-abi
      configPath: join(dataDir, 'studio-config.json'),
      seedDir: join(res, 'seed-data'),
    };
  }
  // dev：main 运行在 <repo>/editor/out/main → 上溯三级到仓库根；可用环境变量覆盖。
  const repoRoot = process.env.SOCIALSIM_REPO_ROOT || resolve(__dirname, '../../..');
  const dataDir = join(repoRoot, 'data');
  return {
    appDir: repoRoot,
    dataDir,
    clientDir: join(repoRoot, 'client', 'dist'),
    bundleRoot: repoRoot,
    nativeRoot: repoRoot,
    configPath: join(dataDir, 'studio-config.json'),
    seedDir: null,
  };
}
