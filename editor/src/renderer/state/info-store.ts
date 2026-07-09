import { useSyncExternalStore } from 'react';

/**
 * Info 栏总线（模块级 pub/sub 单例）：鼠标悬停任意控件/字段时设一句大白话说明，
 * 固定一角的 Info 栏订阅显示（Ableton Info View 范式）。术语解释沉到此处，
 * 控件标签不带解释性括号。内容限一两句话——长文归空态引导或设定文档。
 */

let hint: string | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** 设当前悬停说明（null=清空，回到默认提示）。 */
export function setInfoHint(text: string | null): void {
  if (hint === text) return;
  hint = text;
  emit();
}

export function useInfoHint(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => hint,
  );
}

/**
 * 便捷 props：给任意元素挂上「悬停即在 Info 栏解释」。
 * 用法：<button {...infoOn('驱动模式决定这个账号有多依赖大模型')}>…</button>
 */
export function infoOn(text: string): { onMouseEnter: () => void; onMouseLeave: () => void } {
  return {
    onMouseEnter: () => setInfoHint(text),
    onMouseLeave: () => setInfoHint(null),
  };
}
