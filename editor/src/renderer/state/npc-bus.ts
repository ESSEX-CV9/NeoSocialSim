import { useSyncExternalStore } from 'react';
import type { NpcProfile } from '@socialsim/shared';

/**
 * NPC 档案的跨面板共享存储（模块级 pub/sub 单例，同 pools-bus / preview-bus 范式）：
 * NPC 设计器保存/删除后调 reloadNpcProfiles()，所有订阅面板即时一致，不各存快照。
 */

let snapshot: { profiles: NpcProfile[] | null; error: string | null } = { profiles: null, error: null };
const listeners = new Set<() => void>();

function set(profiles: NpcProfile[] | null, error: string | null): void {
  snapshot = { profiles, error };
  for (const l of listeners) l();
}

/** 重新拉取 NPC 档案并通知订阅面板。出错时保留已有数据，仅记错误。 */
export async function reloadNpcProfiles(): Promise<void> {
  try {
    const res = await fetch(`${window.editor.backendUrl}/api/npc-profiles`);
    if (!res.ok) throw new Error(`backend ${res.status}`);
    const data = (await res.json()) as { profiles?: NpcProfile[] };
    set(data.profiles ?? [], null);
  } catch (e) {
    set(snapshot.profiles, String(e));
  }
}

export function useNpcProfiles(): { profiles: NpcProfile[] | null; error: string | null } {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => snapshot,
  );
}
