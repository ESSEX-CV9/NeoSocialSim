import { contextBridge, ipcRenderer } from 'electron';

const EDITOR_BACKEND_PORT = Number(process.env.EDITOR_BACKEND_PORT ?? 5176);

/** renderer 经 window.editor 拿到后端地址；renderer 只与编辑器后端通信，不直连社交站 server。
 *  openExternal：在系统默认浏览器打开外部 URL（真人「进去玩」打开社交站登录页）。 */
contextBridge.exposeInMainWorld('editor', {
  backendUrl: `http://127.0.0.1:${EDITOR_BACKEND_PORT}`,
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('open-external', url),
});
