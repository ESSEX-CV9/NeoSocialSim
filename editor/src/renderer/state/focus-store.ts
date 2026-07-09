import { useSyncExternalStore } from 'react';

/**
 * 跨面板"当前焦点实体"（模块级 pub/sub 单例）：同一工作区内列表选一个实体，
 * 其它编辑/检视面板订阅同一焦点即联动——治此前"各面板各存选中 handle、彼此不同步"。
 * 目前只用 npc（按 handle），后续可扩 topic/lore 等。ephemeral UI 态，不持久化。
 */

export interface Focus {
  kind: 'npc';
  /** npc 用 handle。 */
  id: string;
}

let focus: Focus | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function setFocus(f: Focus | null): void {
  focus = f;
  emit();
}

/** 聚焦某 NPC（按 handle）。 */
export function setFocusNpc(handle: string): void {
  if (focus?.kind === 'npc' && focus.id === handle) return;
  focus = { kind: 'npc', id: handle };
  emit();
}

export function useFocus(): Focus | null {
  return useSyncExternalStore(subscribe, () => focus);
}

/** 当前聚焦的 NPC handle（无 / 非 npc 焦点则 null）。 */
export function useFocusNpc(): string | null {
  const f = useSyncExternalStore(subscribe, () => focus);
  return f?.kind === 'npc' ? f.id : null;
}
