import type { NpcProfile } from '@socialsim/shared';
import { createResourceStore } from './resource-store.js';

/**
 * NPC 档案的跨面板共享存储：NPC 设计器保存/删除后调 reloadNpcProfiles()，所有订阅面板即时一致。
 * 经通用 createResourceStore 工厂实现（同 pools-bus）。
 */

const store = createResourceStore<NpcProfile[]>(
  '/api/npc-profiles',
  (j) => (j as { profiles?: NpcProfile[] }).profiles ?? [],
);

/** 重新拉取 NPC 档案并通知订阅面板。出错时保留已有数据，仅记错误。 */
export const reloadNpcProfiles = store.reload;

export function useNpcProfiles(): { profiles: NpcProfile[] | null; error: string | null } {
  const { data, error } = store.use();
  return { profiles: data, error };
}
