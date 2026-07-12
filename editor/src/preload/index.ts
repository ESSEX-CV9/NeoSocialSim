import { contextBridge, ipcRenderer } from 'electron';

const EDITOR_BACKEND_PORT = Number(process.env.EDITOR_BACKEND_PORT ?? 5176);

/** renderer 经 window.editor 拿到后端地址；renderer 只与编辑器后端通信，不直连社交站 server。
 *  openExternal：在系统默认浏览器打开外部 URL（真人「进去玩」打开社交站登录页）。 */
contextBridge.exposeInMainWorld('editor', {
  backendUrl: `http://127.0.0.1:${EDITOR_BACKEND_PORT}`,
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('open-external', url),
  /** 自绘标题栏窗口控制（无边框窗口）。 */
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
});
