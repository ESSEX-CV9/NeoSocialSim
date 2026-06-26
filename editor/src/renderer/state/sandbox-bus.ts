import { useSyncExternalStore } from 'react';
import type { SandboxSnapshotDto, SandboxStartMode } from '@socialsim/shared';

/**
 * 跨面板沙盒（状态机干跑）总线：模块级 pub/sub 单例（同 preview-bus.ts 范式）。
 * 持最新快照 + 选中 NPC；面板挂载时自动轮询模拟器控制通道（经编辑器后端代理）取快照。
 * 控制动作（加载/播放/暂停/调速/单步/注入/重置）走编辑器后端，响应即最新快照。
 */

export interface SandboxState {
  snap: SandboxSnapshotDto | null;
  error: string | null;
  /** 检视器选中的 NPC（userId）。 */
  selectedNpc: number | null;
}

const POLL_MS = 500;

let state: SandboxState = { snap: null, error: null, selectedNpc: null };
const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;

function set(patch: Partial<SandboxState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

const base = (): string => window.editor.backendUrl;

async function poll(): Promise<void> {
  try {
    const res = await fetch(`${base()}/api/sandbox/snapshot`);
    if (res.status === 503) {
      set({ error: '模拟器未运行，启动后可用沙盒。', snap: null });
      return;
    }
    const snap = (await res.json()) as SandboxSnapshotDto;
    set({ snap, error: null });
  } catch (e) {
    set({ error: String(e) });
  }
}

/** 通用动作：POST 控制端点，用返回的快照更新状态。 */
async function action(subpath: string, body?: unknown): Promise<void> {
  try {
    const res = await fetch(`${base()}/api/sandbox/${subpath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    if (res.status === 503) {
      set({ error: '模拟器未运行，启动后可用沙盒。' });
      return;
    }
    const snap = (await res.json()) as SandboxSnapshotDto;
    set({ snap, error: null });
  } catch (e) {
    set({ error: String(e) });
  }
}

/** 取当前活动世界 id（沙盒默认加载它，与作者正在建的世界一致）。 */
export async function activeWorldId(): Promise<string | null> {
  try {
    const res = await fetch(`${base()}/api/worlds/active`);
    if (!res.ok) return null;
    const w = (await res.json()) as { meta?: { id?: string } };
    return w.meta?.id ?? null;
  } catch {
    return null;
  }
}

export const sandbox = {
  loadWorld: (worldId: string, mode: SandboxStartMode = 'fresh') => action('load-world', { worldId, mode }),
  reset: () => action('reset'),
  run: () => action('run'),
  pause: () => action('pause'),
  setSpeed: (speed: number) => action('set-speed', { speed }),
  step: (n: number) => action('step', { n }),
  inject: () => action('inject'),
  setLlm: (on: boolean) => action('set-llm', { on }),
  reloadLlm: () => action('reload-llm'),
};

export function setSelectedNpc(userId: number | null): void {
  set({ selectedNpc: userId });
}

export function useSandbox(): SandboxState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      // 首个订阅者：开始轮询。
      if (listeners.size === 1 && !pollTimer) {
        void poll();
        pollTimer = setInterval(() => void poll(), POLL_MS);
      }
      return () => {
        listeners.delete(l);
        // 末个订阅者：停轮询。
        if (listeners.size === 0 && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };
    },
    () => state,
  );
}
