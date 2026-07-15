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
  /** 同组追加的标签页：与本栏主面板放同一个 dockview 组，多标签共用一个位置。 */
  extraTabs?: Array<{ label: string; panel: string }>;
  /** 本栏再上下切分出的行（主面板在上，这些依次叠在下方）——与横向 columns 组合成网格/田字。 */
  rows?: Array<{ label: string; panel: string }>;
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
    id: 'home',
    name: 'ws.home.name',
    icon: 'ri-dashboard-3-line',
    info: 'ws.home.info',
    // 控制中心占主体（左，弹性），服务日志在右（可拖宽）——运维落地页。
    columns: [
      { label: 'col.serviceControl', panel: 'control-center', swappable: false },
      { label: 'col.serviceLogs', panel: 'service-logs', width: 600 },
    ],
  },
  {
    id: 'overview',
    name: 'ws.overview.name',
    icon: 'ri-home-4-line',
    info: 'ws.overview.info',
    // 三分：世界总览（左）+ 世界管理（中，宽）+ 控制台/数据统计上下叠（右）。默认布局烘焙在 default-layouts.ts。
    columns: [
      { label: 'col.overview', panel: 'overview', width: 480 },
      { label: 'col.world', panel: 'world-manager' },
      { label: 'col.console', panel: 'console', width: 340, rows: [{ label: 'col.stats', panel: 'stats' }] },
    ],
  },
  {
    id: 'world',
    name: 'ws.world.name',
    icon: 'ri-tools-line',
    info: 'ws.world.info',
    // 世界设置枢纽在左（主栏）+ 调参独立成右侧栏（从枢纽移出）。
    columns: [
      { label: 'col.worldSetup', component: WorldSetupHub, swappable: false },
      { label: 'col.paramsTuning', panel: 'params-tuning', width: 420 },
    ],
  },
  {
    id: 'npc',
    name: 'ws.npc.name',
    icon: 'ri-user-settings-line',
    info: 'ws.npc.info',
    columns: [
      // 角色设计与真人玩家同区两标签（真人玩家从搭世界枢纽移出，与角色面板共用一个位置）。
      { label: 'col.character', panel: 'npc', extraTabs: [{ label: 'col.player', panel: 'aura' }] },
      { label: 'col.variables', panel: 'variables', width: 500 },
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
      { label: 'col.variables', panel: 'variables', width: 560 },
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
    // 田字（2×2）：LLM 配置(左上)/用量(右上)/档位与调用环节(左下)/Agent 提示词(右下)。
    columns: [
      { label: 'col.llmConfig', panel: 'llm', rows: [{ label: 'col.llmRoles', panel: 'llm-roles' }] },
      { label: 'col.usage', panel: 'usage', rows: [{ label: 'col.agentPrompts', panel: 'agent-prompts' }] },
    ],
  },
  {
    id: 'settings',
    name: 'ws.settings.name',
    icon: 'ri-settings-3-line',
    info: 'ws.settings.info',
    section: 'tools',
    columns: [{ label: 'col.settings', panel: 'app-settings' }],
  },
];

export const workspaceById: Record<string, WorkspaceDef> = Object.fromEntries(WORKSPACES.map((w) => [w.id, w]));
