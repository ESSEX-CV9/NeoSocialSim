import { join, resolve, dirname } from 'node:path';
import { watch, type FSWatcher, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron';
import { ProcessManager, serviceEnv } from './process-manager';
import { ServerAdmin } from './admin';
import { SERVICES, DEFAULT_PORTS, type ServiceId, type PortMap, type StudioConfig } from './types';

/**
 * 合并后的 App 主进程（editor 为主干，吸收原 studio 总控）：
 *  ① fork 编辑器后端子进程（renderer 的唯一数据源，随 App 生命周期自动起）；
 *  ② 进程管家：起停 server/client/simulator 三个受管服务（editor 即本 App，不受管）；
 *  ③ 世界快照/复制/基线（需先停模拟器）+ 端口配置；
 *  ④ 窗口控制 + openExternal。
 *  数据读写一律走编辑器后端（renderer fetch），主进程只放"非主进程干不了"的事。
 */

const BASELINE = 'baseline';

/** 仓库根目录：dev 下 main 运行在 <repo>/editor/out/main，故上溯三级；可用环境变量覆盖（供打包期）。 */
const repoRoot = process.env.SOCIALSIM_REPO_ROOT || resolve(__dirname, '../../..');
/** App 端口配置文件（沿用原 studio 文件名以保留用户已配端口），与其它实例级配置同放 data/。 */
const CONFIG_PATH = join(repoRoot, 'data', 'studio-config.json');
const ADMIN_KEY = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';

const _initialCfg = loadConfig();
let ports: PortMap = _initialCfg.ports;
/** 后端是否托管前端网站（打包正路）。缺省 true。关闭则后端不托管、改用独立 Vite 开发服务器。 */
let serveClient: boolean = _initialCfg.serveClient;
/** 后端起来后是否自动启动模拟器。缺省 false。 */
let autoStartSim: boolean = _initialCfg.autoStartSimulator;
let manager: ProcessManager | null = null;
const admin = new ServerAdmin(() => ports, ADMIN_KEY);
/** 当前主窗口（activate 时可重建）。IPC 只注册一次、经此引用指向当前窗口，避免重复 handle 抛错。 */
let mainWin: BrowserWindow | null = null;

let backend: ChildProcess | null = null;
let backendWatcher: FSWatcher | null = null;
/** 标记主动重启，避免 kill 触发的 exit 被当成异常退出告警。 */
let restarting = false;

function sanitizePort(v: unknown, fallback: number): number {
  const n = Math.floor(Number(v));
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function loadConfig(): { ports: PortMap; serveClient: boolean; autoStartSimulator: boolean } {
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
      autoStartSimulator: cfg.autoStartSimulator === true, // 缺省 false
    };
  } catch {
    return { ports: { ...DEFAULT_PORTS }, serveClient: true, autoStartSimulator: false };
  }
}

/** 落盘完整配置（端口 + 托管开关 + 自动起模拟器）。 */
function persistConfig(): void {
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    writeFileSync(
      CONFIG_PATH,
      JSON.stringify({ ports, serveClientFromBackend: serveClient, autoStartSimulator: autoStartSim }, null, 2),
      'utf-8',
    ); // 无 BOM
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
  persistConfig();
  // 托管开关变了 → 重启后端让 SOCIALSIM_SERVE_CLIENT 生效（后端在跑且非外部占用时）。
  if (serveChanged) {
    const st = manager?.statusOf('server');
    if (st && (st.status === 'running' || st.status === 'starting') && !st.external) void manager?.restart('server');
  }
  return { ports, serveClientFromBackend: serveClient, autoStartSimulator: autoStartSim };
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

/** main 进程 fork 编辑器后端为子进程，并管其生命周期；后端是 renderer 的唯一数据源。 */
function startBackend(): void {
  const entry = join(__dirname, 'server.js');
  // 用系统 node（非 Electron 内置 node）拉起后端：编辑器后端用原生模块 better-sqlite3（只读 sim-trace.db），
  // 须与 server / simulator（tsx 走系统 node）同一 ABI。Electron utilityProcess 的 node ABI 不同，
  // 加载为系统 node 编译的 .node 会报 NODE_MODULE_VERSION 不匹配、读轨迹永远落空。
  // 打包（M5-6）时再改为「为 Electron 重建原生模块 + utilityProcess」。
  const execPath = process.env.npm_node_execpath || process.env.NODE || 'node';
  backend = fork(entry, [], {
    execPath,
    stdio: 'inherit',
    // 由 GUI 进程（无控制台）拉起后端时，fork 的 node 在 Windows 会另开一个控制台窗口；windowsHide 压掉。
    // windowsHide 运行时经 fork→spawn 生效，@types/node 的 ForkOptions 未声明，故 cast。
    windowsHide: true,
    // 注入当前端口配置：后端据此绑口 + 找社交站/模拟器/网站（改端口后重启后端生效）。
    env: { ...process.env, ...serviceEnv('editor', ports) },
  } as ForkOptions);
  backend.on('exit', (code) => {
    if (restarting) return; // 主动重启，静默
    console.error(`[editor-backend] exited with code ${code}`);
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
    frame: false, // 无边框：自绘标题栏（renderer 顶栏兼作拖动区 + 窗口按钮）
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  });
  mainWin = win;

  // 最大化态回推（切换按钮图标）——窗口级监听，随每次建窗添加。
  const pushMax = (): void => win.webContents.send('window:maximized-changed', win.isMaximized());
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
    repoRoot,
    {
      status: (p) => {
        mainWin?.webContents.send('host:status-event', p);
        // 后端起来后自动启动模拟器（开关开时）。start 幂等：已在跑/外部占用不会重复起。
        if (p.id === 'server' && p.status === 'running' && autoStartSim) void manager?.start('simulator');
      },
      log: (p) => mainWin?.webContents.send('host:log-event', p),
    },
    () => ports,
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
  ipcMain.handle('host:get-config', (): StudioConfig => ({ ports, serveClientFromBackend: serveClient, autoStartSimulator: autoStartSim }));
  ipcMain.handle('host:set-config', (_e, cfg: Partial<StudioConfig>): StudioConfig => saveConfig(cfg ?? {}));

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
}

// 在系统默认浏览器打开外部 URL（真人「进去玩」打开社交站前端登录页 / 打开网站）；只放行 http(s)。
ipcMain.handle('open-external', (_e, url: unknown) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
});

Menu.setApplicationMenu(null); // 隐藏默认应用菜单栏（File/Edit/View…）

void app.whenReady().then(() => {
  // preload 按 EDITOR_BACKEND_PORT 计算后端地址：main 先把当前端口写进环境，窗口创建时 preload 继承到正确值。
  process.env.EDITOR_BACKEND_PORT = String(ports.editor);
  startBackend();
  watchBackendForReload();
  createWindow();
  registerHostIpc(); // 只注册一次；handler 经 mainWin 指向当前窗口
  // 后端服务器（社交站 :3000）自动启动——编辑器一切数据依赖它，不起等于不可用（用户要求：必须自动起）。
  // 端口已被外部占用（作者自己在终端起了）则探活即视为运行、不重复起。client/simulator 仍手动。
  void manager?.start('server');
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  backendWatcher?.close();
  restarting = true;
  backend?.kill();
  manager?.stopAll();
});
