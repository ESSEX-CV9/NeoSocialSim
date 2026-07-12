import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type DockviewTheme,
} from 'dockview-react';
import { useI18n } from '@socialsim/ui';
import { PanelBody } from './PanelBody.js';
import { ComingSoon } from '../panels/ComingSoon.js';
import { WorldSetupHub } from '../panels/WorldSetupHub.js';
import { PANELS } from '../panels/registry.js';
import { workspaceById } from '../workspaces/workspaces.js';
import { useShellState, saveDockLayout, getDockLayout } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/**
 * 面板区（dockview）：取代旧的自建一维栏。每个工作区一进去是排好的默认布局（按 workspaces 定义
 * 现搭），之后用户可自由水平/竖向分割、拖拽重排、浮动、关闭、加面板；一键「恢复默认」重搭。
 * 布局按世界+工作区存 layout-store（dockview toJSON）。tab 文案走全局 i18n（locale 变即改标题）。
 * 设计见 docs/editor-redesign.md + 2026-07-12 重构会话。
 */

/** dockview 面板的参数（可序列化）：决定这个面板渲染什么。 */
interface PanelParams {
  /** i18n 键，用作 tab 标题。 */
  labelKey: string;
  /** 注册表面板 id（三选一）。 */
  panelId?: string;
  /** 直挂组件（目前仅搭世界枢纽）。 */
  special?: 'worldSetup';
  /** 待建占位说明。 */
  coming?: string;
}

/** dockview 内容渲染器：按 params 决定渲染注册表面板 / 搭世界枢纽 / 待建占位。 */
function EditorPanelHost({ params }: IDockviewPanelProps) {
  const p = params as unknown as PanelParams;
  const { t } = useI18n();
  const content = p.special === 'worldSetup' ? (
    <WorldSetupHub params={undefined} />
  ) : p.panelId ? (
    <PanelBody type={p.panelId} />
  ) : (
    <ComingSoon label={t(p.labelKey)} hint={p.coming} />
  );
  // 内容最小宽度地板：栏窄于此改横向滚动，而不是让面板内容挤压穿模。
  return (
    <div className="h-full overflow-auto">
      <div className="h-full min-w-[320px]">{content}</div>
    </div>
  );
}

const COMPONENTS = { editorPanel: EditorPanelHost };

export function DockLayout({ colorScheme }: { colorScheme: 'light' | 'dark' }) {
  const { workspace, resetNonce } = useShellState();
  const { t, locale } = useI18n();
  const apiRef = useRef<DockviewApi | null>(null);
  const currentWsRef = useRef(workspace);
  const rebuildingRef = useRef(false);
  const [addOpen, setAddOpen] = useState(false);
  const theme = useMemo<DockviewTheme>(() => dockTheme(colorScheme), [colorScheme]);

  /** 按 workspaces 定义现搭某工作区的默认布局（各栏 → 并排 dockview 面板）。 */
  const buildDefault = useCallback(
    (api: DockviewApi, wsId: string) => {
      const def = workspaceById[wsId];
      if (!def) return;
      let prevId: string | undefined;
      def.columns.forEach((col, i) => {
        const kind = col.panel ?? (col.component ? 'worldSetup' : 'coming');
        const id = `${wsId}:${i}:${kind}`;
        const params: PanelParams = {
          labelKey: col.label,
          ...(col.panel ? { panelId: col.panel } : {}),
          ...(col.component ? { special: 'worldSetup' as const } : {}),
          ...(col.coming ? { coming: col.coming } : {}),
        };
        api.addPanel({
          id,
          component: 'editorPanel',
          title: t(col.label),
          params: params as unknown as Record<string, unknown>,
          ...(prevId ? { position: { referencePanel: prevId, direction: 'right' as const } } : {}),
          ...(col.width ? { initialWidth: col.width } : {}),
        });
        prevId = id;
      });
    },
    [t],
  );

  /** 切到某工作区：有存档用 fromJSON，否则搭默认。重建期间不回存（免覆盖存档）。 */
  const loadWorkspace = useCallback(
    (api: DockviewApi, wsId: string) => {
      rebuildingRef.current = true;
      api.clear();
      const saved = getDockLayout(wsId);
      if (saved) {
        try {
          api.fromJSON(saved);
        } catch {
          api.clear();
          buildDefault(api, wsId);
        }
      } else {
        buildDefault(api, wsId);
      }
      currentWsRef.current = wsId;
      rebuildingRef.current = false;
    },
    [buildDefault],
  );

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      loadWorkspace(event.api, currentWsRef.current);
      event.api.onDidLayoutChange(() => {
        if (rebuildingRef.current) return; // 程序化重建不回存
        saveDockLayout(currentWsRef.current, event.api.toJSON());
      });
    },
    [loadWorkspace],
  );

  // 工作区切换 / 点「恢复默认」（resetNonce 自增）→ 重载布局。
  useEffect(() => {
    const api = apiRef.current;
    if (api) loadWorkspace(api, workspace);
  }, [workspace, resetNonce, loadWorkspace]);

  // 语言切换：就地把每个 tab 标题换成新语言（不重排用户布局）。
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    for (const panel of api.panels) {
      const p = panel.params as unknown as PanelParams | undefined;
      if (p?.labelKey) panel.api.setTitle(t(p.labelKey));
    }
  }, [locale, t]);

  /** 加面板：把选中的注册表面板加到当前活动分组。 */
  const addPanel = useCallback(
    (panelId: string, titleKey: string) => {
      const api = apiRef.current;
      if (!api) return;
      const params: PanelParams = { labelKey: titleKey, panelId };
      api.addPanel({
        id: `${panelId}:${api.panels.length}:${Math.round(performance.now())}`,
        component: 'editorPanel',
        title: t(titleKey),
        params: params as unknown as Record<string, unknown>,
      });
      setAddOpen(false);
    },
    [t],
  );

  return (
    <div className="relative h-full w-full">
      <DockviewReact components={COMPONENTS} onReady={onReady} theme={theme} />

      {/* 加面板菜单：dockview 关掉的面板可从这儿再加回来，也可随意加任意面板到当前分组 */}
      <div className="absolute top-1.5 right-2 z-20">
        <button
          className="ui-iconbtn"
          onClick={() => setAddOpen((v) => !v)}
          {...infoOn(t('shell.addPanel.info'))}
          title={t('shell.addPanel')}
        >
          <i className="ri-add-line" />
        </button>
        {addOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setAddOpen(false)} />
            <div className="absolute right-0 mt-1 z-20 w-44 max-h-[70vh] overflow-auto py-1 ui-card">
              {PANELS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => addPanel(p.id, p.title)}
                  className="w-full text-left px-3 py-1.5 text-[12px] text-(--text-dim) hover:text-(--text) hover:bg-(--surface)"
                >
                  {t(p.title)}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** dockview 主题对象：外框套 .dockview-theme-socialsim（CSS 变量映射到设计令牌，见 index.css）。 */
function dockTheme(colorScheme: 'light' | 'dark'): DockviewTheme {
  return { name: 'socialsim', className: 'dockview-theme-socialsim', colorScheme, gap: 8 };
}
