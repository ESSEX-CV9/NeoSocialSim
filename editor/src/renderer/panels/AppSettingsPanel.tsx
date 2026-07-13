import type { PanelProps } from './types.js';
import { SettingsView } from './ControlCenterPanel.js';

/** 设置面板（独立面板，需后端）：媒体图源 / 视频工具（原控制中心「设置」页签）。LLM 设置在 LLM 接入工作区。 */
export function AppSettingsPanel(_props: PanelProps) {
  return (
    <div className="h-full overflow-auto text-(--text)">
      <SettingsView />
    </div>
  );
}
