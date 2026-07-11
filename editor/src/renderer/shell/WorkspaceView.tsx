import type { ReactNode } from 'react';
import { Splitter } from './Splitter.js';
import { PanelBody } from './PanelBody.js';
import { ComingSoon } from '../panels/ComingSoon.js';
import { PANELS, panelById } from '../panels/registry.js';
import { workspaceById, type ColumnDef } from '../workspaces/workspaces.js';
import { useShellState, setColumnPanel, setColumnWidth } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/**
 * 工作区容器：按当前工作区定义铺三栏，侧栏可拖分隔条改宽、panel 栏可换格。
 * 取代 dockview 的 DockviewReact + PaneHost；无浮动窗/自由停靠（docs/editor-redesign.md 决定"乙"）。
 */
export function WorkspaceView() {
  const { workspace, layouts } = useShellState();
  const def = workspaceById[workspace];
  if (!def) return <div className="p-4 text-(--dim)">未知工作区：{workspace}</div>;
  const ov = layouts[workspace] ?? { panels: {}, widths: {} };
  const cols = def.columns;

  /** 某栏当前宽度（undefined=弹性中栏）。 */
  const widthOf = (i: number): number | undefined => {
    const c = cols[i]!;
    return c.width == null ? undefined : ov.widths[i] ?? c.width;
  };

  const nodes: ReactNode[] = [];
  cols.forEach((c, i) => {
    nodes.push(<Column key={`c${i}`} ws={workspace} idx={i} col={c} width={widthOf(i)} overridePanel={ov.panels[i]} />);
    // 分隔条改本栏与下一栏之间那个固定栏（都弹性则不加）。
    if (i < cols.length - 1) {
      if (cols[i]!.width != null) {
        nodes.push(<Splitter key={`s${i}`} width={widthOf(i)!} dir="left" onResize={(n) => setColumnWidth(workspace, i, n)} />);
      } else if (cols[i + 1]!.width != null) {
        nodes.push(<Splitter key={`s${i}`} width={widthOf(i + 1)!} dir="right" onResize={(n) => setColumnWidth(workspace, i + 1, n)} />);
      }
    }
  });

  return <div className="flex h-full min-h-0">{nodes}</div>;
}

function Column({
  ws,
  idx,
  col,
  width,
  overridePanel,
}: {
  ws: string;
  idx: number;
  col: ColumnDef;
  width?: number | undefined;
  overridePanel?: string | undefined;
}) {
  const panelType = col.panel ? overridePanel ?? col.panel : undefined;
  const swappable = col.panel != null && col.swappable !== false;
  const Comp = col.component;
  const panelInfo = panelType ? panelById[panelType]?.info : undefined;
  return (
    <div className={`min-h-0 min-w-0 flex flex-col ${width != null ? 'shrink-0' : 'flex-1'}`} style={width != null ? { width } : undefined}>
      <div className="flex items-center gap-2 h-6 shrink-0 px-2 border-b border-(--border) bg-(--panel2)">
        {swappable ? (
          <select
            value={panelType}
            onChange={(e) => setColumnPanel(ws, idx, e.target.value)}
            title="换格：把本栏换成别的面板"
            className="bg-(--chip) border border-(--border) rounded text-[11px] text-(--text) px-1 py-0 outline-none cursor-pointer"
          >
            {PANELS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[11px] text-(--dim)">{col.label}</span>
        )}
        {panelInfo && (
          <i className="ri-information-line text-[11px] text-(--dim) cursor-help hover:text-(--text)" {...infoOn(panelInfo)} />
        )}
      </div>
      {/* 内容最小宽度地板：栏窄于此改横向滚动，而不是让面板内容挤压穿模（中文按字竖排堆叠）。 */}
      <div className="flex-1 min-h-0 overflow-auto bg-(--panel)">
        <div className="h-full min-w-80">
          {Comp ? <Comp params={col.params} /> : panelType ? <PanelBody type={panelType} params={col.params} /> : <ComingSoon label={col.label} hint={col.coming} />}
        </div>
      </div>
    </div>
  );
}
