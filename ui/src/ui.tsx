import type { ButtonHTMLAttributes, ReactNode } from 'react';

/** 跨 renderer 共享的基础控件与样式常量（原编辑器 renderer/ui.tsx，抽到共享包供编辑器与 studio 共用）。 */

export const input =
  'bg-(--card) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--accent)';
export const btn =
  'px-2 py-1 text-xs rounded-lg bg-(--card) border border-(--border) text-(--text) hover:bg-(--glass-2) cursor-pointer disabled:opacity-50';
export const btnPrimary =
  'px-2 py-1 text-xs rounded-lg bg-(--accent) border border-(--accent) text-white cursor-pointer disabled:opacity-50';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-(--text-dim) text-[11px] mb-1">{label}</label>
      {children}
    </div>
  );
}

/** 勾选框的视觉体（无输入语义）：供不能内嵌 <input> 的场合（如整行本身是 button）复用同一外观。 */
export function CheckGlyph({ checked, className }: { checked: boolean; className?: string | undefined }) {
  return (
    <span
      className={`inline-flex w-3.5 h-3.5 rounded border items-center justify-center shrink-0 transition-colors ${
        checked ? 'bg-(--accent) border-(--accent)' : 'bg-(--card) border-(--border)'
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
  className?: string | undefined | undefined;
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
      <CheckGlyph checked={checked} className="peer-focus-visible:ring-1 peer-focus-visible:ring-(--accent)" />
      {children}
    </label>
  );
}

/* ============================================================
   设计系统组件（新，配合 theme.css 的 .ui-* 令牌样式；换主题即联动）。
   图标传 Remix Icon 类名（如 'ri-add-line'）。
   ============================================================ */

export type ButtonVariant = 'primary' | 'ghost' | 'danger';

export function Button({
  variant = 'ghost',
  size = 'md',
  icon,
  children,
  className,
  ...rest
}: { variant?: ButtonVariant; size?: 'sm' | 'md'; icon?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`ui-btn ui-btn--${variant}${size === 'sm' ? ' ui-btn--sm' : ''} ${className ?? ''}`} {...rest}>
      {icon && <i className={icon} />}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  className,
  ...rest
}: { icon: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`ui-iconbtn ${className ?? ''}`} {...rest}>
      <i className={icon} />
    </button>
  );
}

export type ChipTone = 'neutral' | 'good' | 'warn' | 'crit';

export function Chip({
  tone = 'neutral',
  dot,
  children,
  className,
}: {
  tone?: ChipTone;
  dot?: boolean;
  children: ReactNode;
  className?: string | undefined;
}) {
  const mod = tone === 'neutral' ? '' : ` ui-chip--${tone}`;
  return (
    <span className={`ui-chip${mod} ${className ?? ''}`}>
      {dot && <span className="dot" />}
      {children}
    </span>
  );
}

/** 开关（switch）。受控：checked + onChange。 */
export function Toggle({
  checked,
  onChange,
  className,
  title,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string | undefined;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      disabled={disabled}
      className={`ui-toggle ${className ?? ''}`}
      onClick={() => onChange(!checked)}
    />
  );
}

/** 分段控件（主题/明暗/语言切换等）。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string | undefined;
}) {
  return (
    <div className={`ui-seg ${className ?? ''}`} role="group">
      {options.map((o) => (
        <button key={o.value} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <div className={`ui-card ${className ?? ''}`}>{children}</div>;
}
