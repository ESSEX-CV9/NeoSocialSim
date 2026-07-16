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

/** 注入给服务的路径/开关。dataDir 打包时指向便携数据目录；不传则各服务用自身默认（dev 下与仓库一致）。 */
export interface ServiceEnvOpts {
  serveClient?: boolean;
  /** 三后端共用的数据目录（SOCIALSIM_DATA_DIR）——打包便携版必给，dev 可省（默认即仓库 data）。 */
  dataDir?: string;
  /** 前端构建产物目录（SOCIALSIM_CLIENT_DIR，仅 server 托管用）。 */
  clientDir?: string;
}

/**
 * 按端口配置给某个服务注入环境变量：让它绑对的口、去对的地方找别人、读对的数据目录。
 * 覆盖的正是各服务 config 里读的那些变量（见 server/simulator/editor 的 config），默认值本就一致。
 * editor 分支供主进程 fork/utilityProcess 编辑器后端时复用（虽不受进程管家管，环境注入口径一致）。
 */
export function serviceEnv(id: ServiceId, ports: PortMap, opts: ServiceEnvOpts = {}): NodeJS.ProcessEnv {
  const { serveClient = false, dataDir, clientDir } = opts;
  const api = `http://127.0.0.1:${ports.server}`;
  const control = `http://127.0.0.1:${ports.simulator}`;
  const trace = `http://127.0.0.1:${ports.editor}`;
  // 数据目录：server/simulator/editor 三后端都读 SOCIALSIM_DATA_DIR（client 不需要）。
  const data = dataDir ? { SOCIALSIM_DATA_DIR: dataDir } : {};
  switch (id) {
    case 'server':
      // serveClient 时让后端静态托管前端网站（打包正路），网站即在 server 端口上。
      return {
        PORT: String(ports.server),
        ...data,
        ...(serveClient ? { SOCIALSIM_SERVE_CLIENT: '1' } : {}),
        ...(clientDir ? { SOCIALSIM_CLIENT_DIR: clientDir } : {}),
      };
    case 'client':
      // vite 端口 + /api 代理目标（vite.config 读这两个变量）。
      return { SOCIALSIM_WEB_PORT: String(ports.client), SOCIALSIM_API_URL: api };
    case 'simulator':
      return { SOCIALSIM_CONTROL_PORT: String(ports.simulator), SOCIALSIM_API_URL: api, SOCIALSIM_TRACE_SINK_URL: trace, ...data };
    case 'editor':
      // 不注入网站地址：网站在哪取决于「后端托管前端」开关，而该开关随时可拨、
      // 这里的 env 却在 fork 那刻就烘死了。由 renderer 现算（state/site-url.ts）。
      return {
        EDITOR_BACKEND_PORT: String(ports.editor),
        SOCIALSIM_API_URL: api,
        SOCIALSIM_CONTROL_URL: control,
        ...data,
      };
    default:
      return {};
  }
}
