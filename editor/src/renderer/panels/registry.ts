import type { FunctionComponent } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { ConsolePanel } from './ConsolePanel.js';
import { TimelinePanel } from './TimelinePanel.js';
import { InspectorPanel } from './InspectorPanel.js';
import { ContentPoolPanel } from './ContentPoolPanel.js';
import { PreviewerPanel } from './PreviewerPanel.js';
import { NpcDesignerPanel } from './NpcDesignerPanel.js';
import { PromptPreviewPanel } from './PromptPreviewPanel.js';
import { BridgePanel } from './bridge/BridgePanel.js';
import { LlmConfigPanel } from './LlmConfigPanel.js';
import { AgentRunsPanel } from './AgentRunsPanel.js';
import { AgentPromptsPanel } from './AgentPromptsPanel.js';
import { InventoryPanel } from './InventoryPanel.js';
import { RosterPanel } from './RosterPanel.js';
import { LorePanel } from './LorePanel.js';
import { PlaceholderPanel } from './PlaceholderPanel.js';

/**
 * 面板注册表：editor 每个里程碑长出的面板都登记在此。
 * id 为面板类型键（PaneHost 下拉的取值）；title 为下拉/标签显示名。
 * 后续面板只把对应项的 component 从占位换成实现，不另起页面路由。
 */
export interface PanelDef {
  id: string;
  title: string;
  component: FunctionComponent<IDockviewPanelProps>;
}

export const PANELS: PanelDef[] = [
  { id: 'console', title: '控制台', component: ConsolePanel },
  { id: 'timeline', title: '时间轴', component: TimelinePanel },
  { id: 'inspector', title: '检视器', component: InspectorPanel },
  { id: 'npc', title: 'NPC 设计器', component: NpcDesignerPanel },
  { id: 'pools', title: '内容池', component: ContentPoolPanel },
  { id: 'preview', title: '预览器', component: PreviewerPanel },
  { id: 'prompt-preview', title: '提示词预览', component: PromptPreviewPanel },
  { id: 'bridge', title: '下行桥编辑', component: BridgePanel },
  { id: 'lore', title: '设定文档', component: LorePanel },
  { id: 'graph', title: '社交图谱', component: PlaceholderPanel },
  { id: 'topics', title: '话题', component: PlaceholderPanel },
  { id: 'stats', title: '数据统计', component: PlaceholderPanel },
  { id: 'media', title: '媒体库', component: PlaceholderPanel },
  { id: 'llm', title: 'LLM 配置', component: LlmConfigPanel },
  { id: 'agent-runs', title: 'Agent 记录', component: AgentRunsPanel },
  { id: 'agent-prompts', title: 'Agent 提示词', component: AgentPromptsPanel },
  { id: 'inventory', title: '库存', component: InventoryPanel },
  { id: 'roster', title: '人口册', component: RosterPanel },
];

export const panelById: Record<string, PanelDef> = Object.fromEntries(PANELS.map((p) => [p.id, p]));
