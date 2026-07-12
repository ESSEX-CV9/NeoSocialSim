import { useEffect, useState } from 'react';

/**
 * 自绘标题栏窗口按钮（无边框窗口）：最小化 / 最大化·还原 / 关闭。
 * 走 window.studio.win 的 IPC；外层 .app-no-drag 避免落在拖动区里点不动。
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    void window.studio.win.isMaximized().then(setMaximized);
    return window.studio.win.onMaximizeChange(setMaximized);
  }, []);

  return (
    <div className="app-no-drag flex items-center">
      <button
        onClick={() => window.studio.win.minimize()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--surface) hover:text-(--text) cursor-pointer transition-colors"
      >
        <i className="ri-subtract-line text-base" />
      </button>
      <button
        onClick={() => window.studio.win.toggleMaximize()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--surface) hover:text-(--text) cursor-pointer transition-colors"
      >
        <i className={`${maximized ? 'ri-file-copy-line' : 'ri-checkbox-blank-line'} text-sm`} />
      </button>
      <button
        onClick={() => window.studio.win.close()}
        className="grid h-8 w-11 place-items-center text-(--text-dim) hover:bg-(--crit) hover:text-white cursor-pointer transition-colors"
      >
        <i className="ri-close-line text-base" />
      </button>
    </div>
  );
}
