import { join, dirname } from 'node:path';
import { watch, type FSWatcher, readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, appendFileSync, renameSync, rmSync } from 'node:fs';
import { fork, execFileSync, type ForkOptions } from 'node:child_process';
import { app, BrowserWindow, ipcMain, Menu, shell, utilityProcess, type UtilityProcess } from 'electron';
import { VelopackApp } from 'velopack';
import { ProcessManager } from './process-manager';
import { serviceEnv } from './service-env';
import { DevLaunchStrategy, PackagedLaunchStrategy, type LaunchStrategy } from './launch-strategy';
import { swapNativeAbi, packagedReady } from './native-abi';
import { resolveRoots } from './paths';
import { ServerAdmin } from './admin';
import { Updater } from './updater';
import { exportWorld, importWorld, type TransferDeps } from './world-transfer';
import { SERVICES, DEFAULT_PORTS, type ServiceId, type PortMap, type StudioConfig, type LaunchMode } from './types';

/**
 * 合并后的 App 主进程（editor 为主干，吸收原 studio 总控）：
 *  ① fork 编辑器后端子进程（renderer 的唯一数据源，随 App 生命周期自动起）；
 *  ② 进程管家：起停 server/client/simulator 三个受管服务（editor 即本 App，不受管）；
 *  ③ 世界快照/复制/基线（需先停模拟器）+ 端口配置；
 *  ④ 窗口控制 + openExternal。
 *  数据读写一律走编辑器后端（renderer fetch），主进程只放"非主进程干不了"的事。
 */

// Velopack 生命周期钩子：必须是主进程最先执行的逻辑（处理 --veloapp-* 安装/更新钩子参数，
// 命中时进程在此直接退出；非打包/非 Velopack 环境是 no-op）。见 docs/m5-app-update.md。
VelopackApp.build()
  .onBeforeUninstallFastCallback(() => {
    // 卸载保数据：卸载器删除安装目录前，把 data/（世界与配置）整体搬到用户文档目录。
    // 同卷 rename 瞬时完成；跨卷（文档目录被重定向时）退回拷贝+删除（FastCallback 有 30s 限时）。
    try {
      const r = resolveRoots();
      if (!existsSync(r.dataDir)) return;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      let docs: string;
      try {
        docs = app.getPath('documents');
      } catch {
        docs = join(app.getPath('home'), 'Documents');
      }
      const dest = join(docs, 'SocialSim Studio', `data-uninstall-backup-${stamp}`);
      mkdirSync(dirname(dest), { recursive: true });
      try {
        renameSync(r.dataDir, dest);
      } catch {
        cpSync(r.dataDir, dest, { recursive: true });
        rmSync(r.dataDir, { recursive: true, force: true });
      }
    } catch {
      /* 备份失败不阻塞卸载 */
    }
  })
  .run();

const BASELINE = 'baseline';

/** 全部数据/资源/bundle 路径的单一解析源（dev 与打包便携版两套布局，见 paths.ts）。 */
const roots = resolveRoots();
/** App 端口配置文件（沿用原 studio 文件名以保留用户已配端口），与其它实例级配置同放 data/。 */
const CONFIG_PATH = roots.configPath;
const ADMIN_KEY = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';

const _initialCfg = loadConfig();
let ports: PortMap = _initialCfg.ports;
/** 后端是否托管前端网站（打包正路）。缺省 true。关闭则后端不托管、改用独立 Vite 开发服务器。 */
let serveClient: boolean = _initialCfg.serveClient;
/** 后端起来后是否自动启动模拟器。缺省 false。 */
let autoStartSim: boolean = _initialCfg.autoStartSimulator;
/** 后端启动方式：dev=系统 node 跑脚本 / packaged=Electron node 跑 bundle（见 native-abi/launch-strategy）。 */
let launchMode: LaunchMode = _initialCfg.launchMode;
/** 启动时自动检查更新（只提示不自动下）。缺省开。 */
let autoCheckUpdates: boolean = _initialCfg.autoCheckUpdates;
let manager: ProcessManager | null = null;
let updater: Updater | null = null;
const admin = new ServerAdmin(() => ports, ADMIN_KEY);
/** 当前主窗口（activate 时可重建）。IPC 只注册一次、经此引用指向当前窗口，避免重复 handle 抛错。 */
let mainWin: BrowserWindow | null = null;
/** 正在退出：退出时子进程会陆续 exit 触发状态回调，此时窗口可能已销毁，别再往它发消息（否则 Object has been destroyed）。 */
let quitting = false;

/** 往 renderer 发消息，先确认窗口/webContents 未销毁且不在退出中——`?.` 挡不住"对象已销毁"。 */
function sendToRenderer(channel: string, payload: unknown): void {
  if (quitting || !mainWin || mainWin.isDestroyed() || mainWin.webContents.isDestroyed()) return;
  mainWin.webContents.send(channel, payload);
}

/** 编辑器后端子进程句柄的归一化封装：dev 走 child_process.fork、packaged 走 utilityProcess.fork，
 *  两者对 kill / 等退出的调用形态归一，供重启与退出清理统一处理。 */
interface BackendHandle {
  kill(): void;
  onExit(cb: () => void): void;
}
let backend: BackendHandle | null = null;
let backendWatcher: FSWatcher | null = null;
/** 标记主动重启，避免 kill 触发的 exit 被当成异常退出告警。 */
let restarting = false;

/** 当前运行模式对应的启动策略（每次 start 现取，切模式即生效）。 */
function currentStrategy(): LaunchStrategy {
  return launchMode === 'packaged'
    ? new PackagedLaunchStrategy(roots.bundleRoot, roots.dataDir, roots.clientDir)
    : new DevLaunchStrategy(roots.appDir, roots.dataDir, roots.clientDir);
}

function sanitizePort(v: unknown, fallback: number): number {
  const n = Math.floor(Number(v));
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function loadConfig(): { ports: PortMap; serveClient: boolean; autoStartSimulator: boolean; autoCheckUpdates: boolean; launchMode: LaunchMode } {
  // 缺省运行模式随环境：打包 App 用正常模式；dev 目录（未打包）用开发模式。
  const defaultMode: LaunchMode = app.isPackaged ? 'packaged' : 'dev';
  try {
    const raw = readFileSync(CONFIG_PATH, 'utf-8').replace(/^﻿/, '');
    const cfg = JSON.parse(raw) as Partial<StudioConfig>;
    const p: Partial<PortMap> = cfg.ports ?? {};
    return {
      ports: {
        server: sanitizePort(p.server, DEFAULT_PORTS.server),
        client: sanitizePort(p.client, DEFAULT_PORTS.client),
        simulator: sanitizePort(p.simulator, DEFAULT_PORTS.simulator),
        editor: sanitizePort(p.editor, DEFAULT_PORTS.editor),
      },
      serveClient: cfg.serveClientFromBackend !== false, // 缺省 true
      autoStartSimulator: cfg.autoStartSimulator !== false, // 缺省 true（端口探活防重启第二实例）
      autoCheckUpdates: cfg.autoCheckUpdates !== false, // 缺省 true（只提示不自动下）
      launchMode: cfg.launchMode === 'packaged' || cfg.launchMode === 'dev' ? cfg.launchMode : defaultMode,
    };
  } catch {
    return { ports: { ...DEFAULT_PORTS }, serveClient: true, autoStartSimulator: true, autoCheckUpdates: true, launchMode: defaultMode };
  }
}

/** 当前内存态配置快照（get-config / setConfig 返回 / 落盘统一用）。 */
function snapshotConfig(): StudioConfig {
  return { ports, serveClientFromBackend: serveClient, autoStartSimulator: autoStartSim, autoCheckUpdates, launchMode };
}

/** 落盘完整配置（端口 + 托管开关 + 自动起模拟器 + 运行模式）。 */
function persistConfig(): void {
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    writeFileSync(CONFIG_PATH, JSON.stringify(snapshotConfig(), null, 2), 'utf-8'); // 无 BOM
  } catch {
    /* 写失败不阻塞运行，内存态已更新 */
  }
}

/** 合并写配置。改了「后端托管前端」且后端在运行则重启后端使新 env 生效。返回内存态。 */
function saveConfig(next: Partial<StudioConfig>): StudioConfig {
  if (next.ports) {
    ports = {
      server: sanitizePort(next.ports.server, ports.server),
      client: sanitizePort(next.ports.client, ports.client),
      simulator: sanitizePort(next.ports.simulator, ports.simulator),
      editor: sanitizePort(next.ports.editor, ports.editor),
    };
  }
  let serveChanged = false;
  if (typeof next.serveClientFromBackend === 'boolean' && next.serveClientFromBackend !== serveClient) {
    serveClient = next.serveClientFromBackend;
    serveChanged = true;
  }
  if (typeof next.autoStartSimulator === 'boolean') autoStartSim = next.autoStartSimulator;
  if (typeof next.autoCheckUpdates === 'boolean') autoCheckUpdates = next.autoCheckUpdates;
  // 运行模式变更不走这里（有停服/换 ABI/重启后端的副作用）——经专门的 host:set-launch-mode 处理。
  persistConfig();
  // 托管开关变了 → 重启后端让 SOCIALSIM_SERVE_CLIENT 生效（后端在跑且非外部占用时）。
  if (serveChanged) {
    const st = manager?.statusOf('server');
    if (st && (st.status === 'running' || st.status === 'starting') && !st.external) void manager?.restart('server');
  }
  return snapshotConfig();
}

/**
 * 切换后端运行模式（dev ↔ packaged）。副作用重：先停所有受管服务 + 编辑器后端（释放对 .node 的占用）→
 * 换对应 ABI 的原生模块 → 用新模式重起编辑器后端 → 重起社交站后端。切正常模式前须有 Electron ABI 预存二进制。
 */
async function switchLaunchMode(next: LaunchMode): Promise<{ ok: boolean; mode: LaunchMode; reason?: string }> {
  if (next !== 'dev' && next !== 'packaged') return { ok: false, mode: launchMode, reason: 'INVALID_MODE' };
  if (next === launchMode) return { ok: true, mode: launchMode };
  // 切正常模式需要 Electron ABI 预存二进制 + 服务 bundle（否则 utilityProcess 加载不了 / 找不到 bundle）。
  if (next === 'packaged' && !packagedReady(roots.nativeRoot)) {
    return { ok: false, mode: launchMode, reason: 'MISSING_ELECTRON_BINARY' };
  }
  // 1) 停一切占用 .node 的进程：受管服务 + 编辑器后端。
  await manager?.stopAllAndWait();
  await killBackendAndWait();
  // 2) 换原生模块 ABI。
  const swap = swapNativeAbi(roots.nativeRoot, next);
  if (!swap.ok) {
    // 换失败：按旧模式把编辑器后端 + 刚停掉的社交站后端都拉回来，别把 App 撂在社交后端 down 的状态。
    startBackend();
    void manager?.start('server');
    return { ok: false, mode: launchMode, reason: swap.reason ?? 'ABI_SWAP_FAILED' };
  }
  // 3) 落新模式，按新模式重起后端 + 社交站。
  launchMode = next;
  persistConfig();
  startBackend();
  void manager?.start('server');
  return { ok: true, mode: launchMode };
}

/**
 * 确保可写数据目录就位。打包便携版首次运行时，把随包的初始数据（global-config / global-pools，git 里那份）
 * 铺进 exe 同级的 data/——之后世界数据都写这里，拷走程序文件夹即带着数据走。dev 下 seedDir=null 不铺（仓库已就位）。
 */
function ensureDataDir(): void {
  try {
    mkdirSync(roots.dataDir, { recursive: true });
    // 种子逐文件补缺：目标文件不存在才拷——新版本新增的默认配置老用户能拿到，用户改过的文件永不覆盖。
    if (roots.seedDir && existsSync(roots.seedDir)) {
      cpSync(roots.seedDir, roots.dataDir, { recursive: true, force: false, errorOnExist: false });
    }
  } catch (err) {
    console.error('[app] 初始化数据目录失败:', err);
  }
}

/** 杀掉仍监听指定端口的进程（孤儿/外部占用）。仅 Windows（netstat/taskkill）。返回杀掉的进程数（不含本进程）。 */
function killPortOccupants(portList: number[]): number {
  if (process.platform !== 'win32') return 0;
  const targets = new Set(portList);
  const pids = new Set<number>();
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', windowsHide: true });
    for (const line of out.split('\n')) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
      if (m && targets.has(Number(m[1]))) {
        const pid = Number(m[2]);
        if (pid && pid !== process.pid) pids.add(pid);
      }
    }
  } catch {
    /* netstat 不可用 */
  }
  let killed = 0;
  for (const pid of pids) {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      killed++;
    } catch {
      /* 已死/无权限 */
    }
  }
  return killed;
}

/** 「强杀孤儿」：先干净停自己拥有的（含编辑器后端）→ 杀仍占服务端口的孤儿/外部进程 → 把编辑器后端拉回来。 */
async function killOrphans(): Promise<{ killed: number }> {
  await manager?.stopAllAndWait();
  await killBackendAndWait();
  const killed = killPortOccupants([ports.server, ports.client, ports.simulator, ports.editor]);
  startBackend(); // 编辑器后端是 renderer 数据源，清完必须拉回来
  return { killed };
}

/** 快照/复原/复制前先停模拟器（避开 npc-state.db 占用），操作完若原先在跑则重启。外部占用的模拟器无法停→报错。 */
async function withSimulatorStopped<T>(fn: () => Promise<T>): Promise<T> {
  const st = manager?.statusOf('simulator');
  const running = !!st && (st.status === 'running' || st.status === 'starting');
  if (running && st!.external) throw new Error('SIM_EXTERNAL');
  if (running) await manager!.stopAndWait('simulator');
  try {
    return await fn();
  } finally {
    if (running) await manager!.start('simulator');
  }
}

/**
 * main 进程拉起编辑器后端子进程，并管其生命周期；后端是 renderer 的唯一数据源。
 * 后端用原生模块 better-sqlite3，其 ABI 须与运行模式匹配（native-abi 已按模式换好 .node）：
 *   · dev      = child_process.fork + 系统 node（tsx 走系统 node，同一 ABI；支持 fs watch 热重载）。
 *   · packaged = utilityProcess.fork + Electron 内置 node（跑打包好的 out/main/server.js，同 Electron ABI）。
 */
function startBackend(): void {
  const entry = join(__dirname, 'server.js');
  // 注入当前端口配置：后端据此绑口 + 找社交站/模拟器/网站（改端口后重启后端生效）。
  const env = { ...process.env, ...serviceEnv('editor', ports, { dataDir: roots.dataDir }) };
  let onExitCbs: Array<() => void> = [];
  const wireExit = (on: (e: 'exit', cb: (code: number | null) => void) => void): void => {
    on('exit', (code) => {
      if (!restarting) {
        console.error(`[editor-backend] exited with code ${code}`);
        backend = null;
      }
      const cbs = onExitCbs;
      onExitCbs = [];
      cbs.forEach((c) => c());
    });
  };

  if (launchMode === 'packaged') {
    const up = utilityProcess.fork(entry, [], { env, serviceName: 'socialsim-editor-backend' });
    backend = { kill: () => up.kill(), onExit: (cb) => onExitCbs.push(cb) };
    wireExit((_e, cb) => up.on('exit', cb));
  } else {
    // 由 GUI 进程（无控制台）拉起后端时，fork 的 node 在 Windows 会另开一个控制台窗口；windowsHide 压掉。
    // windowsHide 运行时经 fork→spawn 生效，@types/node 的 ForkOptions 未声明，故 cast。
    const execPath = process.env.npm_node_execpath || process.env.NODE || 'node';
    const child = fork(entry, [], { execPath, stdio: 'inherit', windowsHide: true, env } as ForkOptions);
    backend = {
      kill: () => {
        try {
          child.kill();
        } catch {
          /* 已死 */
        }
      },
      onExit: (cb) => onExitCbs.push(cb),
    };
    wireExit((_e, cb) => child.on('exit', cb));
  }
}

/** 杀编辑器后端并等它真正退出（切运行模式换 ABI 前用，确保没进程锁着 .node）。 */
function killBackendAndWait(timeoutMs = 6000): Promise<void> {
  return new Promise((res) => {
    if (!backend) return res();
    const b = backend;
    restarting = true; // 抑制"异常退出"告警
    const done = (): void => {
      restarting = false;
      res();
    };
    const timer = setTimeout(done, timeoutMs);
    b.onExit(() => {
      clearTimeout(timer);
      setTimeout(done, 300); // 给 OS 释放文件句柄留一点时间
    });
    b.kill();
    backend = null;
  });
}

/** 重启后端子进程：杀旧、起新。供开发期热重载用。 */
function restartBackend(): void {
  restarting = true;
  try {
    backend?.kill();
  } catch {
    /* 子进程可能已死 */
  }
  backend = null;
  startBackend();
  restarting = false;
  console.log('[editor-backend] restarted (bundle changed)');
}

/**
 * 开发期热重载：electron-vite dev 改后端源码会重新打包 out/main/server.js，
 * 但已 fork 的子进程不会自动加载新 bundle。监听该文件变化即重启子进程，
 * 改后端代码不必手动重启 dev。仅开发期（renderer 走 dev server）启用。
 */
function watchBackendForReload(): void {
  if (!process.env['ELECTRON_RENDERER_URL']) return; // 生产环境 bundle 静态，不监听
  const entry = join(__dirname, 'server.js');
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    backendWatcher = watch(entry, () => {
      // 防抖：一次构建可能触发多次 fs 事件。
      if (timer) clearTimeout(timer);
      timer = setTimeout(restartBackend, 200);
    });
  } catch (err) {
    console.error('[editor-backend] watch failed (hot reload disabled):', err);
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 810, // 宽高比 16:9（宽 1440 → 高 810）
    title: 'SocialSim Studio',
    backgroundColor: '#0f0f0f',
    icon: join(__dirname, '../../build/icon.ico'), // 窗口/任务栏图标（dev 与打包都指到 editor 包内 build/）
    frame: false, // 无边框：自绘标题栏（renderer 顶栏兼作拖动区 + 窗口按钮）
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  });
  mainWin = win;

  // renderer 控制台 + 崩溃落盘到 data/renderer.log：打包后无控制台可看，renderer 崩溃（React 卸载/白屏）
  // 否则无从诊断。这是可长期保留的排障设施，不是临时补丁。
  const rlog = (line: string): void => {
    try {
      appendFileSync(join(roots.dataDir, 'renderer.log'), `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* 落盘失败不影响运行 */
    }
  };
  win.webContents.on('console-message', (...a: unknown[]) => {
    // 跨 Electron 版本签名不一：兼容 (event, level, message, line, sourceId) 与 (event{level,message,...})。
    const ev = a[0] as { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown } | undefined;
    const level = typeof a[1] === 'number' ? a[1] : ev?.level;
    const message = typeof a[2] === 'string' ? a[2] : ev?.message;
    rlog(`[console ${String(level)}] ${String(message)}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => rlog(`[render-process-gone] ${d.reason} exit=${d.exitCode}`));
  win.webContents.on('unresponsive', () => rlog('[unresponsive]'));

  // 最大化态回推（切换按钮图标）——窗口级监听，随每次建窗添加。
  const pushMax = (): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('window:maximized-changed', win.isMaximized());
  };
  win.on('maximize', pushMax);
  win.on('unmaximize', pushMax);

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (rendererUrl) {
    void win.loadURL(rendererUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
  return win;
}

/** 注册主进程 IPC（**只调用一次**）：窗口控制 + 进程管家 + 世界管理（停模拟器协调）+ 端口配置。
 *  所有 handler 经 mainWin 引用指向当前窗口，故 activate 重建窗口不需重注册。 */
function registerHostIpc(): void {
  // 窗口控制（自绘标题栏经 IPC 调用）。
  ipcMain.on('window:minimize', () => mainWin?.minimize());
  ipcMain.on('window:toggle-maximize', () => (mainWin?.isMaximized() ? mainWin.unmaximize() : mainWin?.maximize()));
  ipcMain.on('window:close', () => mainWin?.close());
  ipcMain.handle('window:is-maximized', () => mainWin?.isMaximized() ?? false);

  manager = new ProcessManager(
    {
      status: (p) => {
        sendToRenderer('host:status-event', p);
        // 后端起来后自动启动模拟器（开关开时）。start 幂等：已在跑/外部占用不会重复起。退出中不触发。
        if (!quitting && p.id === 'server' && p.status === 'running' && autoStartSim) void manager?.start('simulator');
      },
      log: (p) => sendToRenderer('host:log-event', p),
    },
    () => ports,
    () => currentStrategy(),
    () => serveClient,
  );

  ipcMain.handle('host:services', () => SERVICES);
  ipcMain.handle('host:statuses', () => manager?.getStatuses() ?? []);
  ipcMain.handle('host:logs', (_e, id: ServiceId) => manager?.getLogs(id) ?? []);
  ipcMain.handle('host:start', (_e, id: ServiceId) => manager?.start(id));
  ipcMain.handle('host:stop', (_e, id: ServiceId) => manager?.stop(id));
  ipcMain.handle('host:restart', (_e, id: ServiceId) => manager?.restart(id));
  ipcMain.handle('host:start-all', () => manager?.startAll());
  ipcMain.handle('host:stop-all', () => manager?.stopAll());
  ipcMain.handle('host:get-config', (): StudioConfig => snapshotConfig());
  ipcMain.handle('host:set-config', (_e, cfg: Partial<StudioConfig>): StudioConfig => saveConfig(cfg ?? {}));
  // 运行模式（dev ↔ packaged）单独走：有停服/换 ABI/重起后端副作用，且可能因缺 Electron 二进制拒绝。
  ipcMain.handle('host:set-launch-mode', (_e, mode: LaunchMode) => switchLaunchMode(mode));
  ipcMain.handle('host:packaged-ready', (): boolean => packagedReady(roots.nativeRoot));
  // 修复编辑器后端 = 强制重启它（renderer 数据源卡住时用）。
  ipcMain.handle('host:restart-backend', async () => {
    await killBackendAndWait();
    startBackend();
  });
  // 强杀孤儿 = 停自己拥有的 + 杀占服务端口的孤儿/外部进程 + 拉回编辑器后端。
  ipcMain.handle('host:kill-orphans', () => killOrphans());

  // ── App 自更新（Velopack + GitHub Releases，见 docs/m5-app-update.md）──
  updater = new Updater(app.isPackaged ? roots.appDir : null, (s) => sendToRenderer('host:update-event', s));
  ipcMain.handle('host:update-state', () => updater?.getState());
  ipcMain.handle('host:update-check', () => updater?.check());
  ipcMain.handle('host:update-download', () => updater?.download());
  ipcMain.handle('host:update-apply', async () => {
    if (!updater) return false;
    // 先优雅停全部受管服务与编辑器后端（免得 SQLite 写一半被 Update.exe 强杀），再排队更新并退出。
    await manager?.stopAllAndWait();
    await killBackendAndWait();
    const ok = updater.applyAndQuit();
    if (ok) app.quit();
    return ok;
  });
  // 常驻版本列表 + 切换到任意版本（升降级都下全量包；数据库不随程序降级，切旧版前建议快照）。
  ipcMain.handle('host:update-versions', () => updater?.listVersions());
  ipcMain.handle('host:update-switch', async (_e, version: string) => {
    if (!updater) return false;
    const pkg = await updater.downloadVersion(String(version));
    if (!pkg) return false;
    await manager?.stopAllAndWait();
    await killBackendAndWait();
    const ok = updater.applyPackageAndQuit(pkg);
    if (ok) app.quit();
    return ok;
  });

  // ── 世界管理（调 server /api/admin/worlds*；快照/复原/复制前先停模拟器）──
  ipcMain.handle('host:worlds', () => admin.listWorlds());
  ipcMain.handle('host:active-world', () => admin.activeWorld());
  ipcMain.handle('host:world-activate', (_e, id: string) => admin.activate(id));
  ipcMain.handle('host:world-copy', (_e, id: string, newId: string) =>
    withSimulatorStopped(() => admin.copyWorld(id, newId)),
  );
  ipcMain.handle('host:snapshots', (_e, id: string) => admin.listSnapshots(id));
  ipcMain.handle('host:snapshot-create', (_e, name: string, desc?: string) =>
    withSimulatorStopped(() => admin.createSnapshot(name, desc)),
  );
  ipcMain.handle('host:snapshot-restore', (_e, id: string, name: string) =>
    withSimulatorStopped(() => admin.restoreSnapshot(id, name)),
  );
  ipcMain.handle('host:snapshot-delete', (_e, id: string, name: string) => admin.deleteSnapshot(id, name));
  // 基线 = 名为 baseline 的快照。设为基线 = 覆盖式重建；复原到基线 = 还原它。
  ipcMain.handle('host:baseline-set', (_e, id: string) =>
    withSimulatorStopped(async () => {
      await admin.deleteSnapshot(id, BASELINE).catch(() => {}); // 无则忽略
      await admin.createSnapshot(BASELINE, '基线');
    }),
  );
  ipcMain.handle('host:baseline-restore', (_e, id: string) =>
    withSimulatorStopped(() => admin.restoreSnapshot(id, BASELINE)),
  );

  // ── 世界导入/导出（.world 世界包，见 world-transfer.ts）──
  const transferDeps: TransferDeps = {
    dataDir: roots.dataDir,
    activeWorldId: async () => (await admin.activeWorld())?.id ?? null,
    createSnapshot: (name, desc) => admin.createSnapshot(name, desc),
    deleteSnapshot: (id, name) => admin.deleteSnapshot(id, name),
    withSimulatorStopped: (fn) => withSimulatorStopped(fn),
  };
  ipcMain.handle('host:world-export', (_e, id: string) => exportWorld(transferDeps, String(id), mainWin));
  ipcMain.handle('host:world-import', (_e, filePath: string | null, newId: string | null) =>
    importWorld(transferDeps, filePath ?? null, newId ?? null, mainWin),
  );
}

// 在系统默认浏览器打开外部 URL（真人「进去玩」打开社交站前端登录页 / 打开网站）；只放行 http(s)。
ipcMain.handle('open-external', (_e, url: unknown) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
});

Menu.setApplicationMenu(null); // 隐藏默认应用菜单栏（File/Edit/View…）

void app.whenReady().then(() => {
  // preload 按 EDITOR_BACKEND_PORT 计算后端地址：main 先把当前端口写进环境，窗口创建时 preload 继承到正确值。
  process.env.EDITOR_BACKEND_PORT = String(ports.editor);
  // 首次运行铺初始数据（打包便携版）；dev 无操作。
  ensureDataDir();
  // 启动前把原生模块 ABI 对齐到配置的运行模式（此刻还没进程占用 .node，可安全换）。
  swapNativeAbi(roots.nativeRoot, launchMode);
  startBackend();
  watchBackendForReload();
  createWindow();
  registerHostIpc(); // 只注册一次；handler 经 mainWin 指向当前窗口
  // 后端服务器（社交站 :3000）自动启动——编辑器一切数据依赖它，不起等于不可用（用户要求：必须自动起）。
  // 端口已被外部占用（作者自己在终端起了）则探活即视为运行、不重复起。client/simulator 仍手动。
  void manager?.start('server');
  // 启动时自动检查更新（设置项缺省开；只提示不自动下载；dev/裸 dist-app 下 updater 不支持即 no-op）。
  if (autoCheckUpdates) void updater?.check();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true; // 先置：随后 kill 子进程触发的 exit 回调不再往（即将销毁的）窗口发消息
  backendWatcher?.close();
  restarting = true;
  backend?.kill();
  manager?.stopAll();
});
