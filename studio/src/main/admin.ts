import type { PortMap, WorldSummary, SnapshotInfo, ActiveWorld } from '../common/types';

/**
 * studio → 社交站 server 的世界管理客户端。/api/admin/worlds* 无鉴权、只连本机，故直接 fetch。
 * server 未启动时请求抛错，调用方按需转成"先启动后端"提示。
 */
export class ServerAdmin {
  constructor(
    private getPorts: () => PortMap,
    private adminKey: string,
  ) {}

  private base(): string {
    return `http://127.0.0.1:${this.getPorts().server}`;
  }

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      // 一律带 admin key：worlds 端点无鉴权（忽略之），媒体/工具/LLM 端点凭它放行（makeAuthOrAdmin）。
      const headers = { ...(init?.headers ?? {}), authorization: `Bearer ${this.adminKey}` };
      res = await fetch(`${this.base()}${path}`, { ...init, headers });
    } catch {
      throw new Error('SERVER_DOWN');
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(body?.error?.message || `HTTP ${res.status}`);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** 通用代理：设置面板（媒体/工具/LLM）用它打任意 server 端点，凭 admin key 放行。 */
  api(method: string, path: string, body?: unknown): Promise<unknown> {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    return this.call<unknown>(path, init);
  }

  private jsonInit(method: string, body?: unknown): RequestInit {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    return init;
  }

  async listWorlds(): Promise<WorldSummary[]> {
    const r = await this.call<{ worlds: WorldSummary[] }>('/api/admin/worlds');
    return r.worlds;
  }

  /** 活动世界；server 未启动或无活动世界时返回 null（不抛，供顶栏静默显示）。 */
  async activeWorld(): Promise<ActiveWorld | null> {
    try {
      const r = await this.call<{ meta: { id: string; name: string }; simTimeMs: number }>('/api/admin/worlds/active');
      return { id: r.meta.id, name: r.meta.name, simTimeMs: r.simTimeMs };
    } catch {
      return null;
    }
  }

  async activate(id: string): Promise<void> {
    await this.call(`/api/admin/worlds/${encodeURIComponent(id)}/activate`, this.jsonInit('POST'));
  }

  async copyWorld(id: string, newId: string): Promise<void> {
    await this.call(`/api/admin/worlds/${encodeURIComponent(id)}/copy`, this.jsonInit('POST', { newId }));
  }

  async listSnapshots(id: string): Promise<SnapshotInfo[]> {
    const r = await this.call<{ snapshots: SnapshotInfo[] }>(`/api/admin/worlds/${encodeURIComponent(id)}/snapshots`);
    return r.snapshots;
  }

  /** 创建快照（server 侧作用于活动世界）。 */
  async createSnapshot(name: string, description?: string): Promise<void> {
    await this.call('/api/admin/worlds/snapshots', this.jsonInit('POST', { name, description }));
  }

  async restoreSnapshot(id: string, name: string): Promise<void> {
    await this.call(
      `/api/admin/worlds/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(name)}/restore`,
      this.jsonInit('POST'),
    );
  }

  async deleteSnapshot(id: string, name: string): Promise<void> {
    await this.call(`/api/admin/worlds/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  }
}
