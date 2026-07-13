import { useSyncExternalStore } from 'react';
import type { SerializedDockview } from 'dockview-react';

/**
 * 自定义布局（tmp-编辑器小改清单 #7）：用户把当前面板排布存成命名布局，显示在 rail、最多 5 个。
 * **全局共享**（所有世界通用）——存 localStorage（纯编辑器 UI 偏好，跟主题/玻璃同类）。
 * 布局内容 = dockview 序列化（面板类型通用、不含世界数据），选中即 fromJSON 应用到当前 dock。
 * 模块级 pub/sub 单例，同 layout-store 范式。
 */

export interface CustomLayout {
  id: string;
  name: string;
  dock: SerializedDockview;
}

const KEY = 'socialsim.editor.customLayouts';
export const MAX_CUSTOM_LAYOUTS = 5;
/** rail 工作区 id 前缀：自定义布局用 `custom:<id>` 作伪工作区 id。 */
export const CUSTOM_PREFIX = 'custom:';

function load(): CustomLayout[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((l): l is CustomLayout => !!l && typeof (l as CustomLayout).id === 'string' && typeof (l as CustomLayout).name === 'string' && !!(l as CustomLayout).dock)
      .slice(0, MAX_CUSTOM_LAYOUTS);
  } catch {
    return [];
  }
}

let layouts: CustomLayout[] = load();
const listeners = new Set<() => void>();

function emit(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(layouts));
  } catch {
    /* 写盘失败不影响当前会话 */
  }
  for (const l of listeners) l();
}

const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `cl_${performance.now().toString(36)}`;

export function listCustomLayouts(): CustomLayout[] {
  return layouts;
}
export function getCustomLayout(id: string): CustomLayout | undefined {
  return layouts.find((l) => l.id === id);
}
/** 新增一个自定义布局（满 5 个返回 null）。 */
export function addCustomLayout(name: string, dock: SerializedDockview): CustomLayout | null {
  if (layouts.length >= MAX_CUSTOM_LAYOUTS) return null;
  const l: CustomLayout = { id: newId(), name: name.trim() || `Layout ${layouts.length + 1}`, dock };
  layouts = [...layouts, l];
  emit();
  return l;
}
export function removeCustomLayout(id: string): void {
  layouts = layouts.filter((l) => l.id !== id);
  emit();
}
export function renameCustomLayout(id: string, name: string): void {
  if (!name.trim()) return;
  layouts = layouts.map((l) => (l.id === id ? { ...l, name: name.trim() } : l));
  emit();
}

export function useCustomLayouts(): CustomLayout[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => layouts,
  );
}
