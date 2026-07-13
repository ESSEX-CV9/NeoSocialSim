import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, useI18n } from '@socialsim/ui';
import { WORKSPACES } from '../workspaces/workspaces.js';
import { useShellState, setWorkspace, captureCurrentDock } from '../state/layout-store.js';
import { useCustomLayouts, addCustomLayout, removeCustomLayout, MAX_CUSTOM_LAYOUTS, CUSTOM_PREFIX } from '../state/custom-layouts.js';
import { infoOn } from '../state/info-store.js';

/**
 * 左竖 rail：工作区导航（轻引导主入口）。窄条只显 icon；鼠标移上去整条向右**覆盖式浮出**
 * （不挤压右侧面板），显示 icon + 面板名；可用底部图钉常驻展开。建构类在上、接入类在分隔线下。
 * 分隔线下方另有「自定义布局」区（#7）：把当前排布存成命名布局，全局共享、最多 5 个。
 */
export function Rail() {
  const { workspace } = useShellState();
  const { t } = useI18n();
  const custom = useCustomLayouts();
  const [pinned, setPinned] = useState(false);
  const [naming, setNaming] = useState<string | null>(null); // 命名弹窗草稿（null=关）
  const build = WORKSPACES.filter((w) => w.section !== 'tools');
  const tools = WORKSPACES.filter((w) => w.section === 'tools');

  const rowCls = (on: boolean): string =>
    `flex items-center gap-2.5 h-9 rounded-[11px] px-[7px] cursor-pointer transition-all duration-200 ${
      on ? 'text-(--accent-ink)' : 'text-(--text-dim) hover:bg-(--surface) hover:text-(--text)'
    }`;
  const rowStyle = (on: boolean) =>
    on ? { background: 'var(--grad-accent)', boxShadow: '0 4px 14px color-mix(in oklab, var(--accent) 45%, transparent)' } : undefined;
  const labelCls = `text-xs font-medium whitespace-nowrap transition-opacity duration-150 ${pinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`;

  const item = (w: (typeof WORKSPACES)[number]) => {
    const on = w.id === workspace;
    return (
      <button key={w.id} onClick={() => setWorkspace(w.id)} {...infoOn(t(w.info))} className={rowCls(on)} style={rowStyle(on)}>
        <i className={`${w.icon} text-[19px] shrink-0 w-[22px] text-center`} />
        <span className={labelCls}>{t(w.name)}</span>
      </button>
    );
  };

  const saveCurrent = (): void => {
    const name = (naming ?? '').trim();
    const dock = captureCurrentDock();
    if (dock) addCustomLayout(name, dock);
    setNaming(null);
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

        {/* 自定义布局区（全局、≤5） */}
        {custom.map((cl) => {
          const id = CUSTOM_PREFIX + cl.id;
          const on = id === workspace;
          return (
            <div key={cl.id} className="relative flex items-center">
              <button onClick={() => setWorkspace(id)} {...infoOn(t('shell.customLayouts.itemInfo', { name: cl.name }))} className={`${rowCls(on)} flex-1 min-w-0`} style={rowStyle(on)}>
                <i className="ri-layout-masonry-line text-[19px] shrink-0 w-[22px] text-center" />
                <span className={`${labelCls} truncate`}>{cl.name}</span>
              </button>
              <button
                onClick={() => removeCustomLayout(cl.id)}
                title={t('shell.customLayouts.delete')}
                className={`absolute right-1 grid place-items-center w-5 h-5 rounded text-(--text-faint) hover:text-(--crit) hover:bg-(--surface) transition-opacity ${pinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
              >
                <i className="ri-close-line text-[13px]" />
              </button>
            </div>
          );
        })}
        {custom.length < MAX_CUSTOM_LAYOUTS && (
          <button
            onClick={() => setNaming('')}
            {...infoOn(t('shell.customLayouts.saveInfo'))}
            className="flex items-center gap-2.5 h-8 rounded-[11px] px-[7px] text-(--text-faint) hover:text-(--accent) cursor-pointer"
          >
            <i className="ri-add-box-line text-[17px] shrink-0 w-[22px] text-center" />
            <span className={`text-xs whitespace-nowrap transition-opacity duration-150 ${pinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
              {t('shell.customLayouts.save')}
            </span>
          </button>
        )}

        <div className="h-px bg-(--border) my-0.5 mx-1" />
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

      {naming !== null &&
        createPortal(
          <div className="fixed inset-0 z-80 bg-black/50 grid place-items-center" onMouseDown={() => setNaming(null)}>
            <div className="w-80 max-w-[90vw] rounded-xl border border-(--border) bg-(--surface) p-4 flex flex-col gap-3" onMouseDown={(e) => e.stopPropagation()}>
              <div className="text-sm font-semibold">{t('shell.customLayouts.nameTitle')}</div>
              <input
                className="ui-input w-full"
                autoFocus
                placeholder={t('shell.customLayouts.namePh')}
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') saveCurrent(); if (e.key === 'Escape') setNaming(null); }}
              />
              <div className="flex items-center gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={() => setNaming(null)}>{t('shell.customLayouts.cancel')}</Button>
                <Button variant="primary" size="sm" onClick={saveCurrent}>{t('shell.customLayouts.saveBtn')}</Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
