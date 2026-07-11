import type { PanelComponent } from '../panels/types.js';
import { WorldSetupHub } from '../panels/WorldSetupHub.js';

/**
 * 工作区定义（docs/editor-redesign.md §3）：rail 按作者动线排序，每个工作区 = 一套排好的默认三栏布局。
 * 栏可指向注册表面板（panel）、直挂组件（component，如搭世界枢纽）、或待建占位（coming）。
 * 侧栏给 width（px，可拖），中栏不给 width = 弹性撑满。
 */

export interface ColumnDef {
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
  name: string;
  icon: string;
  info: string;
  /** 'tools'=rail 分隔线下方（接入与调试）；缺省=建构类，分隔线上方。 */
  section?: 'tools';
  columns: ColumnDef[];
}

export const WORKSPACES: WorkspaceDef[] = [
  {
    id: 'overview',
    name: '世界总览',
    icon: 'ri-home-4-line',
    info: '世界总览与建构进度——从这里开始，看下一步该干嘛。',
    columns: [
      { label: '总览', panel: 'overview' },
      { label: '控制台', panel: 'console', width: 380 },
    ],
  },
  {
    id: 'world',
    name: '搭世界',
    icon: 'ri-tools-line',
    info: '整个世界共享的设定与旋钮：设定文档、参数、派系、话题、内容池、调参、锚点。',
    columns: [{ label: '世界设置', component: WorldSetupHub, swappable: false }],
  },
  {
    id: 'npc',
    name: '建角色',
    icon: 'ri-user-settings-line',
    info: '一个个把角色建出来：身份、数值、人设，以及各状态下怎么说话（下行桥）；社交图谱看你搭出来的关注网。',
    columns: [
      { label: '角色', panel: 'npc' },
      { label: '下行桥', panel: 'bridge', width: 500 },
      { label: '社交图谱', panel: 'graph', width: 340 },
    ],
  },
  {
    id: 'preview',
    name: '预览',
    icon: 'ri-eye-line',
    info: '跑模拟前看清：给定状态拼出的完整提示词、真跑一次的产出、agent 怎么跑。',
    columns: [
      { label: '提示词预览', panel: 'prompt-preview' },
      { label: '预览器', panel: 'preview', width: 440 },
      { label: 'Agent 记录', panel: 'agent-runs', width: 400 },
    ],
  },
  {
    id: 'schedule',
    name: '排程',
    icon: 'ri-calendar-schedule-line',
    info: '手动给角色加历史帖、排未来帖、写旁白：点时间轴空白处加帖，早于现在=历史帖、晚于=排程帖；「铺历史」用大模型按话题批量生成过去的帖子。',
    columns: [
      { label: '时间轴', panel: 'timeline' },
      { label: '铺历史', panel: 'history', width: 460 },
      { label: '检视', panel: 'inspector', width: 320 },
    ],
  },
  {
    id: 'observe',
    name: '观察',
    icon: 'ri-radar-line',
    info: '看世界在干什么、为什么：时间线、人口册、库存、数据统计、决策轨迹。',
    columns: [
      { label: '时间轴', panel: 'timeline' },
      { label: '人口册', panel: 'roster', width: 300 },
      { label: '库存', panel: 'inventory', width: 300 },
      { label: '数据统计', panel: 'stats', width: 300 },
    ],
  },
  {
    id: 'llm',
    name: 'LLM 接入',
    icon: 'ri-plug-line',
    info: '接入模型服务、配各环节用哪个模型、看用量与预算、写 agent 提示词覆盖（跨世界共享）。',
    section: 'tools',
    columns: [
      { label: 'LLM 配置', panel: 'llm' },
      { label: '用量', panel: 'usage', width: 400 },
      { label: 'Agent 提示词', panel: 'agent-prompts', width: 420 },
    ],
  },
];

export const workspaceById: Record<string, WorkspaceDef> = Object.fromEntries(WORKSPACES.map((w) => [w.id, w]));
