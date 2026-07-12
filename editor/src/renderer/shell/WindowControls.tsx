import { useEffect, useState } from 'react';

/**
 * 自绘标题栏窗口按钮（无边框窗口）：最小化 / 最大化·还原 / 关闭。
 * 走 window.editor.win 的 IPC；最大化态由主进程回推以切换中间按钮图标。
 * 外层放 .app-no-drag，避免落在标题栏拖动区里点不动。
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    void window.editor.win.isMaximized().then(setMaximized);
    return window.editor.win.onMaximizeChange(setMaximized);
  }, []);

  return (
    <div className="app-no-drag flex items-center -mr-1">
      <button
        onClick={() => window.editor.win.minimize()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--surface) hover:text-(--text) cursor-pointer transition-colors"
        title="—"
      >
        <i className="ri-subtract-line text-base" />
      </button>
      <button
        onClick={() => window.editor.win.toggleMaximize()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--surface) hover:text-(--text) cursor-pointer transition-colors"
      >
        <i className={`${maximized ? 'ri-file-copy-line' : 'ri-checkbox-blank-line'} text-sm`} />
      </button>
      <button
        onClick={() => window.editor.win.close()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--crit) hover:text-white cursor-pointer transition-colors"
      >
        <i className="ri-close-line text-base" />
      </button>
    </div>
  );
}
