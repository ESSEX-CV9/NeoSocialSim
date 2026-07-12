import { contextBridge, ipcRenderer } from 'electron';
import type { ServiceId, ServiceMeta, StatusPayload, LogPayload, StudioConfig, WorldSummary, SnapshotInfo, ActiveWorld } from '../common/types';

/** renderer 经 window.studio 管理受管服务；一切进程操作走主进程 IPC。 */
contextBridge.exposeInMainWorld('studio', {
  listServices: (): Promise<ServiceMeta[]> => ipcRenderer.invoke('studio:services'),
  getStatuses: (): Promise<StatusPayload[]> => ipcRenderer.invoke('studio:statuses'),
  getLogs: (id: ServiceId): Promise<string[]> => ipcRenderer.invoke('studio:logs', id),
  start: (id: ServiceId): Promise<void> => ipcRenderer.invoke('studio:start', id),
  stop: (id: ServiceId): Promise<void> => ipcRenderer.invoke('studio:stop', id),
  restart: (id: ServiceId): Promise<void> => ipcRenderer.invoke('studio:restart', id),
  startAll: (): Promise<void> => ipcRenderer.invoke('studio:start-all'),
  stopAll: (): Promise<void> => ipcRenderer.invoke('studio:stop-all'),
  getConfig: (): Promise<StudioConfig> => ipcRenderer.invoke('studio:get-config'),
  setConfig: (cfg: StudioConfig): Promise<StudioConfig> => ipcRenderer.invoke('studio:set-config', cfg),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('studio:open-external', url),
  // 世界管理
  listWorlds: (): Promise<WorldSummary[]> => ipcRenderer.invoke('studio:worlds'),
  activeWorld: (): Promise<ActiveWorld | null> => ipcRenderer.invoke('studio:active-world'),
  activateWorld: (id: string): Promise<void> => ipcRenderer.invoke('studio:world-activate', id),
  copyWorld: (id: string, newId: string): Promise<void> => ipcRenderer.invoke('studio:world-copy', id, newId),
  listSnapshots: (id: string): Promise<SnapshotInfo[]> => ipcRenderer.invoke('studio:snapshots', id),
  createSnapshot: (name: string, desc?: string): Promise<void> => ipcRenderer.invoke('studio:snapshot-create', name, desc),
  restoreSnapshot: (id: string, name: string): Promise<void> => ipcRenderer.invoke('studio:snapshot-restore', id, name),
  deleteSnapshot: (id: string, name: string): Promise<void> => ipcRenderer.invoke('studio:snapshot-delete', id, name),
  setBaseline: (id: string): Promise<void> => ipcRenderer.invoke('studio:baseline-set', id),
  restoreBaseline: (id: string): Promise<void> => ipcRenderer.invoke('studio:baseline-restore', id),
  // 设置面板通用代理
  api: (method: string, path: string, body?: unknown): Promise<unknown> => ipcRenderer.invoke('studio:api', method, path, body),
  // 自绘标题栏窗口控制（无边框窗口）
  win: {
    minimize: (): void => ipcRenderer.send('window:minimize'),
    toggleMaximize: (): void => ipcRenderer.send('window:toggle-maximize'),
    close: (): void => ipcRenderer.send('window:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
    onMaximizeChange: (cb: (maximized: boolean) => void): (() => void) => {
      const handler = (_e: unknown, maximized: boolean): void => cb(maximized);
      ipcRenderer.on('window:maximized-changed', handler);
      return () => ipcRenderer.removeListener('window:maximized-changed', handler);
    },
  },
  onStatus: (cb: (p: StatusPayload) => void): (() => void) => {
    const handler = (_e: unknown, p: StatusPayload): void => cb(p);
    ipcRenderer.on('studio:status-event', handler);
    return () => ipcRenderer.off('studio:status-event', handler);
  },
  onLog: (cb: (p: LogPayload) => void): (() => void) => {
    const handler = (_e: unknown, p: LogPayload): void => cb(p);
    ipcRenderer.on('studio:log-event', handler);
    return () => ipcRenderer.off('studio:log-event', handler);
  },
});
