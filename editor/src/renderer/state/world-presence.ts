import { useEffect, useState } from 'react';

/**
 * 「有没有活动世界」的单例轮询——供面板区「无世界」空状态 + 顶栏共用一份轮询（别每个面板各起一个）。
 * 三态：hasWorld（有活动世界）/ 无世界（后端在、就是没建/没激活，409/404）/ backendDown（编辑器后端真连不上）。
 * 这是把「没有打开世界」当一等状态建模的地基，不是给个别面板打补丁。
 */
export interface WorldPresence {
  hasWorld: boolean;
  backendDown: boolean;
  worldId: string;
}

let state: WorldPresence = { hasWorld: false, backendDown: false, worldId: '' };
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function set(next: WorldPresence): void {
  if (next.hasWorld === state.hasWorld && next.backendDown === state.backendDown && next.worldId === state.worldId) return;
  state = next;
  subs.forEach((f) => f());
}

async function poll(): Promise<void> {
  try {
    const res = await fetch(`${window.editor.backendUrl}/api/worlds/active`);
    if (res.status === 409 || res.status === 404) return set({ hasWorld: false, backendDown: false, worldId: '' });
    if (!res.ok) return set({ hasWorld: false, backendDown: true, worldId: '' });
    const w = (await res.json()) as { meta?: { id?: string } };
    set({ hasWorld: true, backendDown: false, worldId: w.meta?.id ?? '' });
  } catch {
    set({ hasWorld: false, backendDown: true, worldId: '' });
  }
}

function ensurePolling(): void {
  if (timer) return;
  void poll();
  timer = setInterval(() => void poll(), 3000);
}

/** 立即重查一次（新建/激活/切换世界后想马上反映时调）。 */
export function refreshWorldPresence(): void {
  void poll();
}

export function useWorldPresence(): WorldPresence {
  const [, rerender] = useState(0);
  useEffect(() => {
    ensurePolling();
    const f = (): void => rerender((x) => x + 1);
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  }, []);
  return state;
}
