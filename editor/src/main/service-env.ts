import type { ServiceId, PortMap } from './types';

/**
 * 给受管子进程的环境：从 App（Electron 主进程）环境里洗掉 electron 注入的变量，
 * 让子进程像从干净终端起脚本一样启动。尤其 ELECTRON_RENDERER_URL 若泄漏进子进程会误导它。
 */
export function cleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ELECTRON_')) continue;
    env[k] = v;
  }
  return env;
}

/**
 * 按端口配置给某个服务注入环境变量：让它绑对的口、去对的地方找别人。
 * 覆盖的正是各服务 config 里读的那些变量（见 server/simulator/editor 的 config），默认值本就一致。
 * editor 分支供主进程 fork/utilityProcess 编辑器后端时复用（虽不受进程管家管，环境注入口径一致）。
 */
export function serviceEnv(id: ServiceId, ports: PortMap, serveClient = false): NodeJS.ProcessEnv {
  const api = `http://127.0.0.1:${ports.server}`;
  const control = `http://127.0.0.1:${ports.simulator}`;
  const trace = `http://127.0.0.1:${ports.editor}`;
  const web = `http://localhost:${ports.client}`;
  switch (id) {
    case 'server':
      // serveClient 时让后端静态托管前端网站（打包正路），网站即在 server 端口上。
      return { PORT: String(ports.server), ...(serveClient ? { SOCIALSIM_SERVE_CLIENT: '1' } : {}) };
    case 'client':
      // vite 端口 + /api 代理目标（vite.config 读这两个变量）。
      return { SOCIALSIM_WEB_PORT: String(ports.client), SOCIALSIM_API_URL: api };
    case 'simulator':
      return { SOCIALSIM_CONTROL_PORT: String(ports.simulator), SOCIALSIM_API_URL: api, SOCIALSIM_TRACE_SINK_URL: trace };
    case 'editor':
      return { EDITOR_BACKEND_PORT: String(ports.editor), SOCIALSIM_API_URL: api, SOCIALSIM_CONTROL_URL: control, SOCIALSIM_WEB_URL: web };
    default:
      return {};
  }
}
