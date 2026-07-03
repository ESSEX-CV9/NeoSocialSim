import type { IDockviewPanelProps } from 'dockview';

/** 空面板占位：验证注册表 + 窗格挂载用；后续被具体功能面板替换。 */
export function PlaceholderPanel(props: IDockviewPanelProps) {
  return (
    <div className="p-4 text-sm text-gray-500 space-y-2">
      <p className="text-gray-300">{props.api.title ?? props.api.id}</p>
      <p>此面板尚未实现。</p>
    </div>
  );
}
