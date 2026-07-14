import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  ServiceId,
  ServiceMeta,
  StatusPayload,
  LogPayload,
  StudioConfig,
  LaunchMode,
  WorldSummary,
  SnapshotInfo,
  ActiveWorld,
} from '../main/types';
import type { UpdateUiState } from '../main/updater';

const EDITOR_BACKEND_PORT = Number(process.env.EDITOR_BACKEND_PORT ?? 5176);

/** 自绘标题栏窗口控制（无边框窗口），editor / host 两个命名空间共用同一套 IPC 通道。 */
const win = {
  minimize: (): void => ipcRenderer.send('window:minimize'),
  toggleMaximize: (): void => ipcRenderer.send('window:toggle-maximize'),
  close: (): void => ipcRenderer.send('window:close'),
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  onMaximizeChange: (cb: (maximized: boolean) => void): (() => void) => {
    const handler = (_e: unknown, maximized: boolean): void => cb(maximized);
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },
};

/** window.editor：renderer 经此拿到编辑器后端地址（一切数据从此处取）+ 打开外链 + 窗口控制。 */
contextBridge.exposeInMainWorld('editor', {
  backendUrl: `http://127.0.0.1:${EDITOR_BACKEND_PORT}`,
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('open-external', url),
  /** 拖拽文件取真实路径（Electron 32 起 File.path 移除，须经 webUtils）。 */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  win,
});

/** window.host：合并后的进程/世界管理面（原 studio 总控），一切进程与停模拟器协调操作走主进程 IPC。 */
contextBridge.exposeInMainWorld('host', {
  listServices: (): Promise<ServiceMeta[]> => ipcRenderer.invoke('host:services'),
  getStatuses: (): Promise<StatusPayload[]> => ipcRenderer.invoke('host:statuses'),
  getLogs: (id: ServiceId): Promise<string[]> => ipcRenderer.invoke('host:logs', id),
  start: (id: ServiceId): Promise<void> => ipcRenderer.invoke('host:start', id),
  stop: (id: ServiceId): Promise<void> => ipcRenderer.invoke('host:stop', id),
  restart: (id: ServiceId): Promise<void> => ipcRenderer.invoke('host:restart', id),
  startAll: (): Promise<void> => ipcRenderer.invoke('host:start-all'),
  stopAll: (): Promise<void> => ipcRenderer.invoke('host:stop-all'),
  getConfig: (): Promise<StudioConfig> => ipcRenderer.invoke('host:get-config'),
  setConfig: (cfg: Partial<StudioConfig>): Promise<StudioConfig> => ipcRenderer.invoke('host:set-config', cfg),
  // 运行模式（dev ↔ packaged）：有停服/换 ABI/重起副作用，返回是否成功（缺 Electron 二进制会拒绝）。
  setLaunchMode: (mode: LaunchMode): Promise<{ ok: boolean; mode: LaunchMode; reason?: string }> =>
    ipcRenderer.invoke('host:set-launch-mode', mode),
  packagedReady: (): Promise<boolean> => ipcRenderer.invoke('host:packaged-ready'),
  // 修复编辑器后端（强制重启）+ 强杀孤儿/占端口进程。
  restartBackend: (): Promise<void> => ipcRenderer.invoke('host:restart-backend'),
  killOrphans: (): Promise<{ killed: number }> => ipcRenderer.invoke('host:kill-orphans'),
  // App 自更新（Velopack + GitHub Releases）：查/下载/重启并应用 + 状态流。
  updateState: (): Promise<UpdateUiState | undefined> => ipcRenderer.invoke('host:update-state'),
  updateCheck: (): Promise<UpdateUiState | undefined> => ipcRenderer.invoke('host:update-check'),
  updateDownload: (): Promise<UpdateUiState | undefined> => ipcRenderer.invoke('host:update-download'),
  updateApply: (): Promise<boolean> => ipcRenderer.invoke('host:update-apply'),
  onUpdateEvent: (cb: (s: UpdateUiState) => void): (() => void) => {
    const handler = (_e: unknown, s: UpdateUiState): void => cb(s);
    ipcRenderer.on('host:update-event', handler);
    return () => ipcRenderer.off('host:update-event', handler);
  },
  updateVersions: (): Promise<UpdateUiState | undefined> => ipcRenderer.invoke('host:update-versions'),
  updateSwitch: (version: string): Promise<boolean> => ipcRenderer.invoke('host:update-switch', version),
  // 世界导入/导出（.world 世界包）。
  worldExport: (id: string): Promise<unknown> => ipcRenderer.invoke('host:world-export', id),
  worldImport: (filePath: string | null, newId: string | null): Promise<unknown> =>
    ipcRenderer.invoke('host:world-import', filePath, newId),
  // 世界管理
  listWorlds: (): Promise<WorldSummary[]> => ipcRenderer.invoke('host:worlds'),
  activeWorld: (): Promise<ActiveWorld | null> => ipcRenderer.invoke('host:active-world'),
  activateWorld: (id: string): Promise<void> => ipcRenderer.invoke('host:world-activate', id),
  copyWorld: (id: string, newId: string): Promise<void> => ipcRenderer.invoke('host:world-copy', id, newId),
  listSnapshots: (id: string): Promise<SnapshotInfo[]> => ipcRenderer.invoke('host:snapshots', id),
  createSnapshot: (name: string, desc?: string): Promise<void> => ipcRenderer.invoke('host:snapshot-create', name, desc),
  restoreSnapshot: (id: string, name: string): Promise<void> => ipcRenderer.invoke('host:snapshot-restore', id, name),
  deleteSnapshot: (id: string, name: string): Promise<void> => ipcRenderer.invoke('host:snapshot-delete', id, name),
  setBaseline: (id: string): Promise<void> => ipcRenderer.invoke('host:baseline-set', id),
  restoreBaseline: (id: string): Promise<void> => ipcRenderer.invoke('host:baseline-restore', id),
  onStatus: (cb: (p: StatusPayload) => void): (() => void) => {
    const handler = (_e: unknown, p: StatusPayload): void => cb(p);
    ipcRenderer.on('host:status-event', handler);
    return () => ipcRenderer.off('host:status-event', handler);
  },
  onLog: (cb: (p: LogPayload) => void): (() => void) => {
    const handler = (_e: unknown, p: LogPayload): void => cb(p);
    ipcRenderer.on('host:log-event', handler);
    return () => ipcRenderer.off('host:log-event', handler);
  },
});
