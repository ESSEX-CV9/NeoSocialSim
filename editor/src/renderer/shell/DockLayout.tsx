import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type IDockviewPanelHeaderProps,
  type IDockviewHeaderActionsProps,
  type DockviewTheme,
} from 'dockview-react';
import { useI18n } from '@socialsim/ui';
import { PanelBody } from './PanelBody.js';
import { ComingSoon } from '../panels/ComingSoon.js';
import { WorldSetupHub } from '../panels/WorldSetupHub.js';
import { NoWorldEmpty } from '../panels/NoWorldEmpty.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { PANELS, panelNeedsWorld } from '../panels/registry.js';
import { useWorldPresence } from '../state/world-presence.js';
import { workspaceById } from '../workspaces/workspaces.js';
import { DEFAULT_LAYOUTS } from '../workspaces/default-layouts.js';
import { useShellState, saveDockLayout, getDockLayout, registerDockApi } from '../state/layout-store.js';
import { getCustomLayout, CUSTOM_PREFIX } from '../state/custom-layouts.js';
import { infoOn } from '../state/info-store.js';

/**
 * 面板区（dockview）：取代旧的自建一维栏。每个工作区一进去是排好的默认布局（按 workspaces 定义
 * 现搭），之后用户可自由水平/竖向分割、拖拽重排、浮动、关闭、加面板；一键「恢复默认」重搭。
 * 布局按世界+工作区存 layout-store（dockview toJSON）。tab 文案走全局 i18n（locale 变即改标题）。
 *
 * 加面板 = 每个分组组头右上角固定一个「＋」（rightHeaderActionsComponent）：点了立刻在本组复制一个
 * 和当前活动标签同类型的新标签页；建好后点标签上的「▾」切换成别的面板（自定义 tab），再拖动排布。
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
  const presence = useWorldPresence();
  // 世界相关面板在没有活动世界时统一显示「无世界」空状态（而非各自报 backend 409）——把「没打开世界」
  // 当一等状态处理，像正常 IDE 没打开工程的欢迎页。运维/实例级/引导面板不受此限（panelNeedsWorld）。
  const needsWorld = !!p.panelId && panelNeedsWorld(p.panelId);
  // 内容按 panelId 优先判定：切换面板类型只往 params 写 panelId，不必清旧的 special/coming——
  // panelId 一在即以它为准（从搭世界枢纽/待建位切成真面板也能就地生效）。
  const content =
    needsWorld && !presence.hasWorld ? (
      <NoWorldEmpty />
    ) : p.panelId ? (
      <PanelBody type={p.panelId} />
    ) : p.special === 'worldSetup' ? (
      <WorldSetupHub params={undefined} />
    ) : (
      <ComingSoon label={t(p.labelKey)} hint={p.coming} />
    );
  // 内容最小宽度地板：栏窄于此改横向滚动，而不是让面板内容挤压穿模。
  // 每个面板各包一层错误边界（key=panelId）：某面板对新世界数据崩溃只塌它自己，不连累同工作区其它面板。
  return (
    <div className="h-full overflow-auto">
      <div className="h-full min-w-[320px]">
        <ErrorBoundary key={p.panelId ?? p.special ?? 'x'} title={t('err.boundary.title')} hint={t('err.boundary.hint')} retryLabel={t('err.boundary.retry')}>
          {content}
        </ErrorBoundary>
      </div>
    </div>
  );
}

const COMPONENTS = { editorPanel: EditorPanelHost };

/** 生成新面板的唯一 id（时间戳 + 自增计数，防同毫秒多次点击撞号）。 */
let panelSeq = 0;
function newPanelId(base: string): string {
  panelSeq += 1;
  return `${base}:${Math.round(performance.now())}:${panelSeq}`;
}

/** 克隆一份面板参数（「新建标签页 = 复制当前面板」；无来源则回落第一个注册面板）。 */
function clonePanelParams(src: PanelParams | undefined): PanelParams {
  const first = PANELS[0];
  const s = src ?? (first ? { labelKey: first.title, panelId: first.id } : { labelKey: 'panel' });
  return {
    labelKey: s.labelKey,
    ...(s.panelId ? { panelId: s.panelId } : {}),
    ...(s.special ? { special: s.special } : {}),
    ...(s.coming ? { coming: s.coming } : {}),
  };
}

/** 标签标题跟随 dockview 内部 title（切换类型 / 切语言都经 setTitle 驱动，保证就地更新）。 */
function useLiveTitle(api: IDockviewPanelHeaderProps['api'], fallback: string): string {
  const [title, setTitle] = useState(api.title ?? fallback);
  useEffect(() => {
    const d = api.onDidTitleChange((e) => setTitle(e.title));
    if (api.title && api.title !== title) setTitle(api.title);
    return () => d.dispose();
    // 只在 api 变化时重订阅；title 作对比读现值即可，不入依赖免重复订阅。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  return title;
}

/**
 * 自定义标签：面板名 +「▾」（切换这个标签是什么面板）+「×」（关闭）。
 * ▾ 弹出面板类型清单（portal 挂 body，避开标签条的溢出裁剪）；选一个即就地把本标签换成那个面板。
 */
function EditorTab(props: IDockviewPanelHeaderProps) {
  const { t } = useI18n();
  const p = props.params as unknown as PanelParams;
  const title = useLiveTitle(props.api, t(p.labelKey));
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  const openMenu = (e: React.MouseEvent): void => {
    e.stopPropagation();
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setMenuPos({ x: Math.min(r.left, window.innerWidth - 184), y: r.bottom + 2 });
    setOpen(true);
  };

  const pick = (panelId: string, titleKey: string): void => {
    const next: PanelParams = { labelKey: titleKey, panelId };
    props.api.updateParameters(next as unknown as Record<string, unknown>);
    props.api.setTitle(t(titleKey));
    setOpen(false);
  };

  return (
    <div className="flex items-center gap-1 h-full pl-1.5 pr-1.5 select-none">
      {/* 面板名 + ▾ 整块是一个按钮（点哪都能切换面板类型）；外框高亮色示意「这是可点的按钮」。 */}
      <button
        ref={btnRef}
        className="flex items-center gap-1 min-w-0 h-5.5 px-2 rounded-md border border-(--accent) text-(--text) hover:bg-(--accent)/12 transition-colors"
        onClick={openMenu}
        title={t('shell.tab.switch')}
      >
        <span className="truncate text-[12px]">{title}</span>
        <i className="ri-arrow-down-s-line text-[13px] shrink-0 text-(--accent)" />
      </button>
      <button
        className="shrink-0 grid place-items-center w-5.5 h-5.5 rounded-md border border-(--border) text-(--text-faint) hover:text-(--text) hover:bg-(--surface)"
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          props.api.close();
        }}
        title={t('shell.tab.close')}
      >
        <i className="ri-close-line text-[13px]" />
      </button>

      {open && menuPos &&
        createPortal(
          <>
            <div className="fixed inset-0 z-59" onPointerDown={() => setOpen(false)} />
            <div
              className="fixed z-60 w-44 max-h-[70vh] overflow-auto py-1 ui-card"
              style={{ left: menuPos.x, top: menuPos.y }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {PANELS.map((pd) => (
                <button
                  key={pd.id}
                  onClick={() => pick(pd.id, pd.title)}
                  className={`w-full text-left px-3 py-1.5 text-[12px] hover:bg-(--surface) ${
                    p.panelId === pd.id ? 'text-(--accent)' : 'text-(--text-dim) hover:text-(--text)'
                  }`}
                >
                  {t(pd.title)}
                </button>
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

/** 组头右侧控件：固定一个「＋」——在本组新建一个复制当前活动标签的标签页。 */
function GroupHeaderControls(props: IDockviewHeaderActionsProps) {
  const { t } = useI18n();
  const add = (): void => {
    const active = props.activePanel ?? props.panels[props.panels.length - 1];
    const clone = clonePanelParams(active?.params as unknown as PanelParams | undefined);
    const base = clone.panelId ?? clone.special ?? 'panel';
    props.containerApi.addPanel({
      id: newPanelId(base),
      component: 'editorPanel',
      title: t(clone.labelKey),
      params: clone as unknown as Record<string, unknown>,
      position: { referenceGroup: props.group },
    });
  };
  return (
    <div className="flex items-center h-full pr-1">
      <button
        className="grid place-items-center w-6 h-6 rounded-md border border-(--border) text-(--text-dim) hover:text-(--text) hover:bg-(--surface)"
        onClick={add}
        title={t('shell.tab.add')}
        {...infoOn(t('shell.tab.add.info'))}
      >
        <i className="ri-add-line text-[15px]" />
      </button>
    </div>
  );
}

export function DockLayout({ colorScheme }: { colorScheme: 'light' | 'dark' }) {
  const { workspace, resetNonce } = useShellState();
  const { t, locale } = useI18n();
  const apiRef = useRef<DockviewApi | null>(null);
  const currentWsRef = useRef(workspace);
  const rebuildingRef = useRef(false);
  const theme = useMemo<DockviewTheme>(() => dockTheme(colorScheme), [colorScheme]);

  /** 搭某工作区默认布局：有 2D 默认布局（default-layouts）优先 fromJSON，否则按 workspaces 的栏定义现搭。 */
  const buildDefault = useCallback(
    (api: DockviewApi, wsId: string) => {
      // 自定义布局（custom:<id>）：应用用户存的 dock 快照。
      if (wsId.startsWith(CUSTOM_PREFIX)) {
        const cl = getCustomLayout(wsId.slice(CUSTOM_PREFIX.length));
        if (cl) {
          try {
            api.fromJSON(cl.dock);
          } catch {
            api.clear();
          }
        }
        return;
      }
      const baked = DEFAULT_LAYOUTS[wsId];
      if (baked) {
        try {
          api.fromJSON(baked);
          return;
        } catch {
          api.clear(); // 坏了退回栏定义现搭
        }
      }
      const def = workspaceById[wsId];
      if (!def) return;
      let prevId: string | undefined;
      const mainIds: string[] = [];
      // 第一趟：各栏主面板横排（+ 同组标签页）。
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
        // 同组追加标签页：放进本栏主面板所在的 dockview 组（direction within），多标签共用一个位置。
        (col.extraTabs ?? []).forEach((tab, ti) => {
          const tabParams: PanelParams = { labelKey: tab.label, panelId: tab.panel };
          api.addPanel({
            id: `${wsId}:${i}:tab${ti}:${tab.panel}`,
            component: 'editorPanel',
            title: t(tab.label),
            params: tabParams as unknown as Record<string, unknown>,
            position: { referencePanel: id, direction: 'within' as const },
          });
        });
        mainIds[i] = id;
        prevId = id;
      });
      // 第二趟：各栏下方补行（上下切分，与横排组合成网格/田字）。先建完整横排再切行，避免 grid 错乱。
      def.columns.forEach((col, i) => {
        let lastId = mainIds[i]!;
        (col.rows ?? []).forEach((row, ri) => {
          const rid = `${wsId}:${i}:row${ri}:${row.panel}`;
          const rParams: PanelParams = { labelKey: row.label, panelId: row.panel };
          api.addPanel({
            id: rid,
            component: 'editorPanel',
            title: t(row.label),
            params: rParams as unknown as Record<string, unknown>,
            position: { referencePanel: lastId, direction: 'below' as const },
          });
          lastId = rid;
        });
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
      registerDockApi(event.api); // 供「存为自定义布局」抓当前排布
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

  return (
    <div className="relative h-full w-full">
      <DockviewReact
        components={COMPONENTS}
        defaultTabComponent={EditorTab}
        rightHeaderActionsComponent={GroupHeaderControls}
        onReady={onReady}
        theme={theme}
      />
    </div>
  );
}

/** dockview 主题对象：外框套 .dockview-theme-socialsim（CSS 变量映射到设计令牌，见 index.css）。 */
function dockTheme(colorScheme: 'light' | 'dark'): DockviewTheme {
  return { name: 'socialsim', className: 'dockview-theme-socialsim', colorScheme, gap: 8 };
}
