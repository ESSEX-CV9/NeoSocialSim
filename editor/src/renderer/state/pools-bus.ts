import type { Fragment, GrammarSlot, PoolGrammarRef } from '@socialsim/shared';
import { createResourceStore } from './resource-store.js';

/**
 * 内容池数据的跨面板共享存储：多个内容池面板订阅同一份数据，任何一处保存/删除后调 reloadPools()，
 * 所有面板与其弹窗即时一致。经通用 createResourceStore 工厂实现（同 npc-bus）。
 */

export type Scope = 'global' | 'world';
export interface ComponentEntry { name: string; fragments: Fragment[]; scope: Scope; group: string }
export interface GrammarEntry { name: string; slots: GrammarSlot[]; scope: Scope; group: string }
export interface PoolEntry {
  id: string;
  dimensions: Record<string, string>;
  allowedModes?: string[];
  grammars: PoolGrammarRef[];
  fragments?: Record<string, Fragment[]>;
  scope: Scope;
  group: string;
}
export interface PoolsView { components: ComponentEntry[]; grammars: GrammarEntry[]; pools: PoolEntry[] }

const store = createResourceStore<PoolsView>('/api/content-pools', (j) => j as PoolsView);

/** 重新拉取内容池三层并通知所有订阅面板。出错时保留已有数据，仅记错误。 */
export const reloadPools = store.reload;

export function usePoolsView(): { view: PoolsView | null; error: string | null } {
  const { data, error } = store.use();
  return { view: data, error };
}
