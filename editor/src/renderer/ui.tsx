import type { ReactNode } from 'react';

/**
 * 全 renderer 共享的基础控件与样式常量（原散落各面板的本地副本收敛于此）。
 * 数据访问助手（api / mediaFileUrl 等）仍在 panels/npc/ui.ts——这里只放视觉层。
 */

export const input =
  'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
export const btn =
  'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer disabled:opacity-50';
export const btnPrimary =
  'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer disabled:opacity-50';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-(--dim) text-[11px] mb-1">{label}</label>
      {children}
    </div>
  );
}

/** 勾选框的视觉体（无输入语义）：供不能内嵌 <input> 的场合（如整行本身是 button）复用同一外观。 */
export function CheckGlyph({ checked, className }: { checked: boolean; className?: string }) {
  return (
    <span
      className={`inline-flex w-3.5 h-3.5 rounded border items-center justify-center shrink-0 transition-colors ${
        checked ? 'bg-(--blue) border-(--blue)' : 'bg-(--chip) border-(--border)'
      } ${className ?? ''}`}
    >
      {checked && <i className="ri-check-line text-white text-[11px] leading-none" />}
    </span>
  );
}

/** 统一勾选框：隐藏原生 input（保留键盘/无障碍语义），外观走 CheckGlyph。label 内容作 children 传入。 */
export function Checkbox({
  checked,
  onChange,
  children,
  className,
  title,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
  className?: string | undefined;
  title?: string | undefined;
  disabled?: boolean | undefined;
}) {
  return (
    <label
      className={`inline-flex items-center gap-1.5 cursor-pointer select-none ${disabled ? 'opacity-50 pointer-events-none' : ''} ${className ?? ''}`}
      title={title}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <CheckGlyph checked={checked} className="peer-focus-visible:ring-1 peer-focus-visible:ring-(--blue)" />
      {children}
    </label>
  );
}
