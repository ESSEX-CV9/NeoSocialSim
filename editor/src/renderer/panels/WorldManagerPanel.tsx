import type { PanelProps } from './types.js';
import { WorldManager } from '../shell/WorldManager.js';
import { WorldsView } from './ControlCenterPanel.js';

/**
 * 世界管理面板（独立面板，需后端）：
 *  · 列全部世界切换（激活）+ 新建世界 —— shell WorldManager。
 *  · 当前世界的存快照 / 设为基线 / 复原基线 / 复制世界 + 快照列表 —— WorldsView（原控制中心「世界」页签）。
 */
export function WorldManagerPanel(_props: PanelProps) {
  return (
    <div className="h-full overflow-auto text-(--text)">
      <div className="px-6 pt-5">
        <WorldManager />
      </div>
      <WorldsView />
    </div>
  );
}
