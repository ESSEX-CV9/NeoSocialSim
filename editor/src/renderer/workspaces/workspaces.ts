import type { PanelComponent } from '../panels/types.js';
import { WorldSetupHub } from '../panels/WorldSetupHub.js';

/**
 * 工作区定义（docs/editor-redesign.md §3）：rail 按作者动线排序，每个工作区 = 一套排好的默认三栏布局。
 * 栏可指向注册表面板（panel）、直挂组件（component，如搭世界枢纽）、或待建占位（coming）。
 * 侧栏给 width（px，可拖），中栏不给 width = 弹性撑满。
 */

export interface ColumnDef {
  /** i18n 键（在 i18n/messages.ts）；渲染处用 t(label) 解析，不放字面文案。 */
  label: string;
  /** 注册表面板 id（与 component/coming 三选一）。 */
  panel?: string;
  /** 直挂组件（不进注册表，如搭世界枢纽）。 */
  component?: PanelComponent;
  /** 待建占位说明。 */
  coming?: string;
  params?: Record<string, unknown>;
  /** 固定宽 px；缺省=弹性中栏。 */
  width?: number;
  /** 允许换格（默认：panel 栏可换、component/coming 栏不可）。 */
  swappable?: boolean;
}

export interface WorkspaceDef {
  id: string;
  /** i18n 键（在 i18n/messages.ts）；渲染处用 t(name) 解析。 */
  name: string;
  icon: string;
  /** i18n 键：工作区的一句话说明（rail 悬停显示在底部 Info 栏）。 */
  info: string;
  /** 'tools'=rail 分隔线下方（接入与调试）；缺省=建构类，分隔线上方。 */
  section?: 'tools';
  columns: ColumnDef[];
}

export const WORKSPACES: WorkspaceDef[] = [
  {
    id: 'overview',
    name: 'ws.overview.name',
    icon: 'ri-home-4-line',
    info: 'ws.overview.info',
    columns: [
      { label: 'col.overview', panel: 'overview' },
      { label: 'col.console', panel: 'console', width: 380 },
    ],
  },
  {
    id: 'world',
    name: 'ws.world.name',
    icon: 'ri-tools-line',
    info: 'ws.world.info',
    columns: [{ label: 'col.worldSetup', component: WorldSetupHub, swappable: false }],
  },
  {
    id: 'npc',
    name: 'ws.npc.name',
    icon: 'ri-user-settings-line',
    info: 'ws.npc.info',
    columns: [
      { label: 'col.character', panel: 'npc' },
      { label: 'col.bridge', panel: 'bridge', width: 500 },
      { label: 'col.graph', panel: 'graph', width: 340 },
    ],
  },
  {
    id: 'preview',
    name: 'ws.preview.name',
    icon: 'ri-eye-line',
    info: 'ws.preview.info',
    columns: [
      { label: 'col.promptPreview', panel: 'prompt-preview' },
      { label: 'col.previewer', panel: 'preview', width: 440 },
      { label: 'col.agentRuns', panel: 'agent-runs', width: 400 },
    ],
  },
  {
    id: 'schedule',
    name: 'ws.schedule.name',
    icon: 'ri-calendar-schedule-line',
    info: 'ws.schedule.info',
    columns: [
      { label: 'col.timeline', panel: 'timeline' },
      { label: 'col.history', panel: 'history', width: 460 },
      { label: 'col.inspect', panel: 'inspector', width: 320 },
    ],
  },
  {
    id: 'observe',
    name: 'ws.observe.name',
    icon: 'ri-radar-line',
    info: 'ws.observe.info',
    columns: [
      { label: 'col.timeline', panel: 'timeline' },
      { label: 'col.roster', panel: 'roster', width: 300 },
      { label: 'col.inventory', panel: 'inventory', width: 300 },
      { label: 'col.stats', panel: 'stats', width: 300 },
    ],
  },
  {
    id: 'llm',
    name: 'ws.llm.name',
    icon: 'ri-plug-line',
    info: 'ws.llm.info',
    section: 'tools',
    columns: [
      { label: 'col.llmConfig', panel: 'llm' },
      { label: 'col.usage', panel: 'usage', width: 400 },
      { label: 'col.agentPrompts', panel: 'agent-prompts', width: 420 },
    ],
  },
];

export const workspaceById: Record<string, WorkspaceDef> = Object.fromEntries(WORKSPACES.map((w) => [w.id, w]));
