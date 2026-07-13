import { join } from 'node:path';
import { copyFileSync, existsSync } from 'node:fs';
import type { LaunchMode } from './types';

/**
 * 两种 ABI 的 better-sqlite3 二进制切换（见 scripts/build-native-electron.mjs 的背景说明）。
 * dev 与 packaged 用不同 MODULE_VERSION（127 vs 130），同一份 .node 只认一种；切模式时把对应那份拷到
 * node_modules 的加载点。**必须在三后端都停止时调用**（运行中的进程锁着文件，拷贝会 EBUSY）。
 *
 * 路径以 nativeRoot 为基准：dev 下 = 仓库根；打包后由调用方指向打包资源根（步骤 3 再接）。
 */
export function nativeAbiPaths(nativeRoot: string): { live: string; node: string; electron: string } {
  return {
    live: join(nativeRoot, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node'),
    node: join(nativeRoot, 'editor/native-abi/node/better_sqlite3.node'),
    electron: join(nativeRoot, 'editor/native-abi/electron/better_sqlite3.node'),
  };
}

/**
 * 正常模式是否可跑：需要 ① Electron ABI 预存二进制（build:native:electron）
 * ② server / simulator 两个服务 bundle（build:services）。缺任一都无法切正常模式。
 */
export function packagedReady(nativeRoot: string): boolean {
  return (
    existsSync(nativeAbiPaths(nativeRoot).electron) &&
    existsSync(join(nativeRoot, 'server/dist/server.bundle.mjs')) &&
    existsSync(join(nativeRoot, 'simulator/dist/simulator.bundle.mjs'))
  );
}

/**
 * 把目标模式对应 ABI 的原生二进制拷到加载点（幂等，尽力而为）。
 * 预存二进制缺失则跳过——此时相信 live 里那份本就对（dev=npm 装的系统 abi / 打包=随包的 electron abi）。
 * 返回 false 仅当拷贝真的失败（如文件被占用）。
 */
export function swapNativeAbi(nativeRoot: string, mode: LaunchMode): { ok: boolean; reason?: string } {
  const p = nativeAbiPaths(nativeRoot);
  const src = mode === 'packaged' ? p.electron : p.node;
  if (!existsSync(src)) return { ok: true, reason: 'NO_STASH_ASSUME_LIVE_OK' };
  try {
    copyFileSync(src, p.live);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}
