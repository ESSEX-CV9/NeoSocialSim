import { useSyncExternalStore } from 'react';

/**
 * 服务端数据缓存 store 工厂：统一"拉取 + 缓存 + 通知订阅面板"的样板（取代 pools-bus / npc-bus 各写一遍）。
 * 保存动作后调 reload() 失效重取，所有订阅面板即时一致（不各存快照）。出错保留已有数据、仅记错误。
 */

export interface ResourceState<T> {
  data: T | null;
  error: string | null;
}

export interface ResourceStore<T> {
  use(): ResourceState<T>;
  reload(): Promise<void>;
}

export function createResourceStore<T>(path: string, extract: (json: unknown) => T): ResourceStore<T> {
  let snap: ResourceState<T> = { data: null, error: null };
  const listeners = new Set<() => void>();

  function emit(): void {
    for (const l of listeners) l();
  }

  async function reload(): Promise<void> {
    try {
      const res = await fetch(`${window.editor.backendUrl}${path}`);
      if (!res.ok) throw new Error(`backend ${res.status}`);
      snap = { data: extract(await res.json()), error: null };
    } catch (e) {
      snap = { data: snap.data, error: String(e) };
    }
    emit();
  }

  function subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }

  function use(): ResourceState<T> {
    return useSyncExternalStore(subscribe, () => snap);
  }

  return { use, reload };
}
