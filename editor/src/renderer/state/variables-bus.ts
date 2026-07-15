import type { VariableCard } from '@socialsim/shared';
import { createResourceStore } from './resource-store.js';

/**
 * 变量面板的跨面板共享存储（模块级 pub/sub 单例）：「变量」面板与 NPC 设计器「变量」页共用一份。
 * 任一处保存/删卡后调 reloadVariables()，所有订阅面板即时一致（不各存快照）。
 * 数据来自编辑器后端 GET /api/variables：全局出厂卡 + 活动世界卡两层 + 两级补充说明。
 */

export interface VariablesView {
  global: Record<string, VariableCard>;
  world: Record<string, VariableCard>;
  extra: { global: string; world: string };
}

const store = createResourceStore<VariablesView>(
  '/api/variables',
  (j) => {
    const v = (j ?? {}) as Partial<VariablesView>;
    return {
      global: v.global ?? {},
      world: v.world ?? {},
      extra: { global: v.extra?.global ?? '', world: v.extra?.world ?? '' },
    };
  },
);

/** 重新拉取变量面板两层并通知订阅面板。出错时保留已有数据，仅记错误。 */
export const reloadVariables = store.reload;

export function useVariables(): { view: VariablesView | null; error: string | null } {
  const { data, error } = store.use();
  return { view: data, error };
}
