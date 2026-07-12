/** Studio 主进程 / preload / renderer 三方共用的进程管理类型。纯类型 + 静态元数据，无运行时依赖。 */

export type ServiceId = 'server' | 'client' | 'simulator' | 'editor';

/** 未启动 / 启动中 / 运行中 / 异常退出。external 另由 StatusPayload 携带。 */
export type ServiceStatus = 'stopped' | 'starting' | 'running' | 'crashed';

/** 受管服务的静态描述。labelKey/descKey 是 i18n key，不含具体文案；端口是可编辑配置、不在此处。 */
export interface ServiceMeta {
  id: ServiceId;
  labelKey: string;
  descKey: string;
}

export const SERVICES: ServiceMeta[] = [
  { id: 'server', labelKey: 'svc.server', descKey: 'svc.server.desc' },
  { id: 'client', labelKey: 'svc.client', descKey: 'svc.client.desc' },
  { id: 'simulator', labelKey: 'svc.simulator', descKey: 'svc.simulator.desc' },
  { id: 'editor', labelKey: 'svc.editor', descKey: 'svc.editor.desc' },
];

/** 四个受管服务的端口。studio 是同时起这四个的进程，故当"端口的唯一权威"：
 *  按此配置给每个子进程注入一致的环境变量（谁绑哪个口、谁去哪找别人），也用它探活。
 *  默认与 CLAUDE.md 一致：server 3000 / client 5173 / simulator 控制口 5177 / editor 后端 5176。 */
export type PortMap = Record<ServiceId, number>;

export const DEFAULT_PORTS: PortMap = {
  server: 3000,
  client: 5173,
  simulator: 5177,
  editor: 5176,
};

export interface StudioConfig {
  ports: PortMap;
}

export interface StatusPayload {
  id: ServiceId;
  status: ServiceStatus;
  /** 端口已被 studio 之外的进程占用（如作者自己在终端起了 dev 脚本）：studio 不拥有它，禁停/禁重启。 */
  external: boolean;
}

export interface LogPayload {
  id: ServiceId;
  chunk: string;
}

// ── 世界管理（studio → server /api/admin/worlds*）──

/** 世界列表项（与 server WorldSummary 对齐，只取 studio 用得上的字段）。 */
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
