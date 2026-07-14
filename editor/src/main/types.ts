/** 合并后的主进程 / preload / renderer 三方共用的进程管理类型。纯类型 + 静态元数据，无运行时依赖。
 *  源自原 studio/src/common/types.ts；editor 为主干合并后落此处。 */

/** 端口权威覆盖四个服务（含 editor 自己的后端口），但**受管可起停的**只有前三个（editor 即 App 本身）。 */
export type ServiceId = 'server' | 'client' | 'simulator' | 'editor';

/** 未启动 / 启动中 / 运行中 / 异常退出。external 另由 StatusPayload 携带。 */
export type ServiceStatus = 'stopped' | 'starting' | 'running' | 'crashed';

/** 受管服务的静态描述。labelKey/descKey 是 i18n key，不含具体文案；端口是可编辑配置、不在此处。 */
export interface ServiceMeta {
  id: ServiceId;
  labelKey: string;
  descKey: string;
}

/** 受管（可起停）服务：**不含 editor**——editor 后端随 App 生命周期自动起，不作为起停卡片。 */
export const SERVICES: ServiceMeta[] = [
  { id: 'server', labelKey: 'svc.server', descKey: 'svc.server.desc' },
  { id: 'client', labelKey: 'svc.client', descKey: 'svc.client.desc' },
  { id: 'simulator', labelKey: 'svc.simulator', descKey: 'svc.simulator.desc' },
];

/** 四个服务的端口。合并后的 App 是同时管这些的进程，故当"端口的唯一权威"：
 *  按此配置给每个子进程注入一致的环境变量（谁绑哪个口、谁去哪找别人），也用它探活；
 *  editor 端口用于 fork 编辑器后端。默认与 CLAUDE.md 一致：server 3000 / client 5173 / simulator 控制口 5177 / editor 后端 5176。 */
export type PortMap = Record<ServiceId, number>;

export const DEFAULT_PORTS: PortMap = {
  server: 3000,
  client: 5173,
  simulator: 5177,
  editor: 5176,
};

export interface StudioConfig {
  ports: PortMap;
  /** 后端是否静态托管前端网站（打包正路）。缺省=true。关闭则后端不托管、改用独立 Vite 开发服务器（热重载）。 */
  serveClientFromBackend: boolean;
  /** 后端（server）起来后是否自动启动模拟器。缺省=true（起服务顺带跑起模拟器；端口探活防止起第二实例，见 memory single-simulator-instance-only）。 */
  autoStartSimulator: boolean;
  /** 启动时自动检查更新（只提示、不自动下载）。缺省=true。 */
  autoCheckUpdates: boolean;
  /**
   * 后端服务的启动方式（M5-6 打包）：
   *   'dev'      = 系统 node 跑 dev 脚本（tsx 热重载），改代码即时生效，开发用。
   *   'packaged' = Electron 内置 node（utilityProcess）跑打包好的 bundle，打包 App 的正常运行方式。
   * 缺省随环境：dev 目录=dev，打包 App=packaged（见 main/index.ts）。切换时先停三服务→换原生模块 ABI→重启。
   */
  launchMode: LaunchMode;
}

/** 运行模式（单一定义源）：dev = 系统 node 跑 dev 脚本；packaged = Electron node 跑 bundle。 */
export type LaunchMode = 'dev' | 'packaged';

export interface StatusPayload {
  id: ServiceId;
  status: ServiceStatus;
  /** 端口已被 App 之外的进程占用（如作者自己在终端起了 dev 脚本）：不拥有它，禁停/禁重启。 */
  external: boolean;
}

export interface LogPayload {
  id: ServiceId;
  chunk: string;
}

// ── 世界管理（→ server /api/admin/worlds*）──

/** 世界列表项（与 server WorldSummary 对齐，只取用得上的字段）。 */
export interface WorldSummary {
  id: string;
  name: string;
  description: string;
  active: boolean;
}

export interface SnapshotInfo {
  name: string;
  description: string;
  createdAtRealMs: number;
}

export interface ActiveWorld {
  id: string;
  name: string;
  simTimeMs: number;
}
