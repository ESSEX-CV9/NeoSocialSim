import { join, resolve, dirname } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron';
import { ProcessManager } from './process-manager';
import { ServerAdmin } from './admin';
import { SERVICES, DEFAULT_PORTS, type ServiceId, type PortMap, type StudioConfig } from '../common/types';

const BASELINE = 'baseline';

/** 仓库根目录：dev 下 main 运行在 <repo>/studio/out/main，故上溯三级；可用环境变量覆盖（供打包期）。 */
const repoRoot = process.env.SOCIALSIM_REPO_ROOT || resolve(__dirname, '../../..');
/** studio 自己的配置文件（端口等），与其他实例级配置（media-search.json/llm-config.json）同放 data/。 */
const CONFIG_PATH = join(repoRoot, 'data', 'studio-config.json');

let ports: PortMap = loadPorts();
let manager: ProcessManager | null = null;
const ADMIN_KEY = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';
const admin = new ServerAdmin(() => ports, ADMIN_KEY);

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

function sanitizePort(v: unknown, fallback: number): number {
  const n = Math.floor(Number(v));
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function loadPorts(): PortMap {
  try {
    const raw = readFileSync(CONFIG_PATH, 'utf-8').replace(/^﻿/, '');
    const cfg = JSON.parse(raw) as Partial<StudioConfig>;
    const p: Partial<PortMap> = cfg.ports ?? {};
    return {
      server: sanitizePort(p.server, DEFAULT_PORTS.server),
      client: sanitizePort(p.client, DEFAULT_PORTS.client),
      simulator: sanitizePort(p.simulator, DEFAULT_PORTS.simulator),
      editor: sanitizePort(p.editor, DEFAULT_PORTS.editor),
    };
  } catch {
    return { ...DEFAULT_PORTS };
  }
}

function savePorts(next: Partial<PortMap>): PortMap {
  ports = {
    server: sanitizePort(next.server, ports.server),
    client: sanitizePort(next.client, ports.client),
    simulator: sanitizePort(next.simulator, ports.simulator),
    editor: sanitizePort(next.editor, ports.editor),
  };
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    writeFileSync(CONFIG_PATH, JSON.stringify({ ports }, null, 2), 'utf-8'); // 无 BOM
  } catch {
    /* 写失败不阻塞运行，内存态已更新 */
  }
  return ports;
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 780,
    title: 'SocialSim Studio',
    backgroundColor: '#000000',
    frame: false, // 无边框：自绘标题栏（顶栏兼作拖动区 + 窗口按钮）
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  });

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (rendererUrl) {
    void win.loadURL(rendererUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
  return win;
}

function registerIpc(win: BrowserWindow): void {
  manager = new ProcessManager(
    repoRoot,
    {
      status: (p) => win.webContents.send('studio:status-event', p),
      log: (p) => win.webContents.send('studio:log-event', p),
    },
    () => ports,
  );

  ipcMain.handle('studio:services', () => SERVICES);
  ipcMain.handle('studio:statuses', () => manager?.getStatuses() ?? []);
  ipcMain.handle('studio:logs', (_e, id: ServiceId) => manager?.getLogs(id) ?? []);
  ipcMain.handle('studio:start', (_e, id: ServiceId) => manager?.start(id));
  ipcMain.handle('studio:stop', (_e, id: ServiceId) => manager?.stop(id));
  ipcMain.handle('studio:restart', (_e, id: ServiceId) => manager?.restart(id));
  ipcMain.handle('studio:start-all', () => manager?.startAll());
  ipcMain.handle('studio:stop-all', () => manager?.stopAll());
  ipcMain.handle('studio:get-config', (): StudioConfig => ({ ports }));
  ipcMain.handle('studio:set-config', (_e, cfg: StudioConfig): StudioConfig => ({ ports: savePorts(cfg?.ports ?? {}) }));

  // ── 世界管理（调 server /api/admin/worlds*；快照/复原/复制前先停模拟器）──
  ipcMain.handle('studio:worlds', () => admin.listWorlds());
  ipcMain.handle('studio:active-world', () => admin.activeWorld());
  ipcMain.handle('studio:world-activate', (_e, id: string) => admin.activate(id));
  ipcMain.handle('studio:world-copy', (_e, id: string, newId: string) =>
    withSimulatorStopped(() => admin.copyWorld(id, newId)),
  );
  ipcMain.handle('studio:snapshots', (_e, id: string) => admin.listSnapshots(id));
  ipcMain.handle('studio:snapshot-create', (_e, name: string, desc?: string) =>
    withSimulatorStopped(() => admin.createSnapshot(name, desc)),
  );
  ipcMain.handle('studio:snapshot-restore', (_e, id: string, name: string) =>
    withSimulatorStopped(() => admin.restoreSnapshot(id, name)),
  );
  ipcMain.handle('studio:snapshot-delete', (_e, id: string, name: string) => admin.deleteSnapshot(id, name));
  // 基线 = 名为 baseline 的快照。设为基线 = 覆盖式重建；复原到基线 = 还原它。
  ipcMain.handle('studio:baseline-set', (_e, id: string) =>
    withSimulatorStopped(async () => {
      await admin.deleteSnapshot(id, BASELINE).catch(() => {}); // 无则忽略
      await admin.createSnapshot(BASELINE, '基线');
    }),
  );
  ipcMain.handle('studio:baseline-restore', (_e, id: string) =>
    withSimulatorStopped(() => admin.restoreSnapshot(id, BASELINE)),
  );

  // 设置面板通用代理（媒体/工具/LLM 端点，凭 admin key）。
  ipcMain.handle('studio:api', (_e, method: string, path: string, body?: unknown) => admin.api(method, path, body));
  ipcMain.handle('studio:open-external', (_e, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
  });

  // 窗口控制（自绘标题栏，无边框窗口）+ 最大化态回推。
  ipcMain.on('window:minimize', () => win.minimize());
  ipcMain.on('window:toggle-maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.on('window:close', () => win.close());
  ipcMain.handle('window:is-maximized', () => win.isMaximized());
  const pushMax = (): void => win.webContents.send('window:maximized-changed', win.isMaximized());
  win.on('maximize', pushMax);
  win.on('unmaximize', pushMax);
}

Menu.setApplicationMenu(null); // 隐藏默认应用菜单栏（File/Edit/View…）

void app.whenReady().then(() => {
  const win = createWindow();
  registerIpc(win);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  manager?.stopAll();
});
