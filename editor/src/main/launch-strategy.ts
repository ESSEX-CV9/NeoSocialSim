import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { ServiceId, PortMap } from './types';
import { cleanChildEnv, serviceEnv } from './service-env';

/**
 * 进程管家不直接碰底层进程句柄，只经 ManagedChild 这层最小接口——好让「dev 用 npm 脚本」
 * 与「打包用 utilityProcess 跑 bundle」两种启动方式对进程管家透明（见 LaunchStrategy）。
 */
export interface ManagedChild {
  readonly pid: number | undefined;
  onStdout(cb: (chunk: string) => void): void;
  onStderr(cb: (chunk: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

/** 一种「怎么把某个服务跑起来」的策略。dev=系统 node 跑 dev 脚本；packaged=Electron node 跑 bundle。 */
export interface LaunchStrategy {
  readonly mode: 'dev' | 'packaged';
  launch(id: ServiceId, ports: PortMap, serveClient: boolean): ManagedChild;
}

/** 杀掉 npm→node 进程树。Windows 走 taskkill /T（shell 起的不是直接子进程，普通 kill 杀不到）。 */
function killChildTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid == null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(-pid, 'SIGTERM'); // detached=true 使子进程自成进程组，-pid 杀整组
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 已死 */
      }
    }
  }
}

/** 开发策略：spawn `npm run dev:<svc>`（系统 node + tsx 热重载）。与合并前进程管家的行为逐字一致。 */
export class DevLaunchStrategy implements LaunchStrategy {
  readonly mode = 'dev' as const;
  private static readonly DEV_SCRIPTS: Record<'server' | 'client' | 'simulator', string> = {
    server: 'dev:server',
    client: 'dev:client',
    simulator: 'dev:simulator',
  };

  /** @param repoRoot npm 脚本的 cwd（仓库根）。dataDir/clientDir 注入给服务（dev 下即仓库 data / client dist）。 */
  constructor(
    private readonly repoRoot: string,
    private readonly dataDir: string,
    private readonly clientDir: string,
  ) {}

  launch(id: ServiceId, ports: PortMap, serveClient: boolean): ManagedChild {
    const script = DevLaunchStrategy.DEV_SCRIPTS[id as 'server' | 'client' | 'simulator'];
    if (!script) throw new Error(`no dev script for service ${id}`);
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', script], {
      cwd: this.repoRoot,
      // Windows：spawn .cmd 需 shell；windowsHide 压掉 shell 弹出的 cmd 控制台窗口。
      shell: process.platform === 'win32',
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...cleanChildEnv(), ...serviceEnv(id, ports, { serveClient, dataDir: this.dataDir, clientDir: this.clientDir }) },
    });
    return {
      get pid() {
        return child.pid;
      },
      onStdout: (cb) => child.stdout?.on('data', (d: Buffer) => cb(d.toString())),
      onStderr: (cb) => child.stderr?.on('data', (d: Buffer) => cb(d.toString())),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => killChildTree(child),
    };
  }
}

/** 正常（打包）策略：utilityProcess.fork 跑打包好的 bundle（Electron 内置 node，原生模块须 Electron ABI）。 */
export class PackagedLaunchStrategy implements LaunchStrategy {
  readonly mode = 'packaged' as const;

  /** @param bundleRoot bundle 基准目录（dev=仓库根 / 打包=resources）；dataDir/clientDir 注入给服务。 */
  constructor(
    private readonly bundleRoot: string,
    private readonly dataDir: string,
    private readonly clientDir: string,
  ) {}

  private bundlePath(id: ServiceId): string {
    switch (id) {
      case 'server':
        return join(this.bundleRoot, 'server/dist/server.bundle.mjs');
      case 'simulator':
        return join(this.bundleRoot, 'simulator/dist/simulator.bundle.mjs');
      default:
        // client 在打包形态由后端静态托管，无独立进程可跑。
        throw new Error(`service ${id} has no bundle in packaged mode`);
    }
  }

  launch(id: ServiceId, ports: PortMap, serveClient: boolean): ManagedChild {
    const entry = this.bundlePath(id);
    const child: UtilityProcess = utilityProcess.fork(entry, [], {
      stdio: ['ignore', 'pipe', 'pipe'], // 捕获 stdout/stderr 供日志坞
      env: { ...cleanChildEnv(), ...serviceEnv(id, ports, { serveClient, dataDir: this.dataDir, clientDir: this.clientDir }) },
      serviceName: `socialsim-${id}`,
    });
    return {
      get pid() {
        return child.pid;
      },
      onStdout: (cb) => child.stdout?.on('data', (d: Buffer) => cb(d.toString())),
      onStderr: (cb) => child.stderr?.on('data', (d: Buffer) => cb(d.toString())),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => {
        child.kill(); // utilityProcess 是直接子进程，无需 taskkill /T
      },
    };
  }
}
