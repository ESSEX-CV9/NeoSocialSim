import { useState } from 'react';
import { useI18n } from '@socialsim/ui';
import { WORKSPACES } from '../workspaces/workspaces.js';
import { useShellState, setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/**
 * 左竖 rail：工作区导航（轻引导主入口）。窄条只显 icon；鼠标移上去整条向右**覆盖式浮出**
 * （不挤压右侧面板），显示 icon + 面板名；可用底部图钉常驻展开。建构类在上、接入类在分隔线下。
 */
export function Rail() {
  const { workspace } = useShellState();
  const { t } = useI18n();
  const [pinned, setPinned] = useState(false);
  const build = WORKSPACES.filter((w) => w.section !== 'tools');
  const tools = WORKSPACES.filter((w) => w.section === 'tools');

  const item = (w: (typeof WORKSPACES)[number]) => {
    const on = w.id === workspace;
    return (
      <button
        key={w.id}
        onClick={() => setWorkspace(w.id)}
        {...infoOn(t(w.info))}
        className={`flex items-center gap-2.5 h-9 rounded-[11px] px-[7px] cursor-pointer transition-all duration-200 ${
          on ? 'text-(--accent-ink)' : 'text-(--text-dim) hover:bg-(--surface) hover:text-(--text)'
        }`}
        style={on ? { background: 'var(--grad-accent)', boxShadow: '0 4px 14px color-mix(in oklab, var(--accent) 45%, transparent)' } : undefined}
      >
        <i className={`${w.icon} text-[19px] shrink-0 w-[22px] text-center`} />
        <span className={`text-xs font-medium whitespace-nowrap transition-opacity duration-150 ${pinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
          {t(w.name)}
        </span>
      </button>
    );
  };

  return (
    // 外层 54px 占位（保证面板区不被挤）；内层绝对定位、hover/固定时加宽覆盖在面板之上。
    <div className="relative w-[54px] shrink-0 z-30">
      <div
        className={`group absolute inset-y-0 left-0 flex flex-col gap-1 py-2 px-1.5 bg-(--glass-2) border-r border-(--border) glass-blur overflow-hidden transition-[width,box-shadow] duration-200 ease-out ${
          pinned ? 'w-[196px] shadow-md' : 'w-[54px] hover:w-[196px] hover:shadow-md'
        }`}
      >
        {build.map(item)}
        <div className="flex-1" />
        {tools.map(item)}
        <button
          onClick={() => setPinned((v) => !v)}
          title={pinned ? t('shell.rail.unpin') : t('shell.rail.pin')}
          className="flex items-center gap-2.5 h-8 rounded-[11px] px-[7px] text-(--text-faint) hover:text-(--text) cursor-pointer"
        >
          <i className={`${pinned ? 'ri-pushpin-fill' : 'ri-pushpin-line'} text-[17px] shrink-0 w-[22px] text-center`} />
          <span className={`text-xs whitespace-nowrap transition-opacity duration-150 ${pinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
            {pinned ? t('shell.rail.unpin') : t('shell.rail.pin')}
          </span>
        </button>
      </div>
    </div>
  );
}
