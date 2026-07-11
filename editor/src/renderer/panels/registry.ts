import { OverviewPanel } from './OverviewPanel.js';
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
import { TopicsPanel } from './TopicsPanel.js';
import { FactionsPanel } from './FactionsPanel.js';
import { TuningPanel } from './TuningPanel.js';
import { StatsPanel } from './StatsPanel.js';
import { ParamsPanel } from './ParamsPanel.js';
import { MediaLibraryPanel } from './MediaLibraryPanel.js';
import { GraphPanel } from './GraphPanel.js';
import { UsagePanel } from './UsagePanel.js';
import { LorePanel } from './LorePanel.js';
import { AuraPanel } from './AuraPanel.js';
import type { PanelComponent } from './types.js';

/**
 * 面板注册表：只登记已实现的面板（换格下拉与搭世界枢纽从此取）。
 * 待建的能力不在此摆空入口——由工作区/枢纽定义的 coming 字段做「待建」引导（见 workspaces.ts / WorldSetupHub）。
 */
export interface PanelDef {
  id: string;
  title: string;
  component: PanelComponent;
}

export const PANELS: PanelDef[] = [
  { id: 'overview', title: '世界总览', component: OverviewPanel },
  { id: 'console', title: '控制台', component: ConsolePanel },
  { id: 'timeline', title: '时间轴', component: TimelinePanel },
  { id: 'inspector', title: '检视器', component: InspectorPanel },
  { id: 'npc', title: 'NPC 设计器', component: NpcDesignerPanel },
  { id: 'pools', title: '内容池', component: ContentPoolPanel },
  { id: 'preview', title: '预览器', component: PreviewerPanel },
  { id: 'prompt-preview', title: '提示词预览', component: PromptPreviewPanel },
  { id: 'bridge', title: '下行桥编辑', component: BridgePanel },
  { id: 'lore', title: '设定文档', component: LorePanel },
  { id: 'llm', title: 'LLM 配置', component: LlmConfigPanel },
  { id: 'agent-runs', title: 'Agent 记录', component: AgentRunsPanel },
  { id: 'agent-prompts', title: 'Agent 提示词', component: AgentPromptsPanel },
  { id: 'inventory', title: '库存', component: InventoryPanel },
  { id: 'roster', title: '人口册', component: RosterPanel },
  { id: 'topics', title: '话题', component: TopicsPanel },
  { id: 'factions', title: '派系与对立', component: FactionsPanel },
  { id: 'tuning', title: '确定性调参', component: TuningPanel },
  { id: 'stats', title: '数据统计', component: StatsPanel },
  { id: 'params', title: '参数定义', component: ParamsPanel },
  { id: 'media', title: '媒体库', component: MediaLibraryPanel },
  { id: 'graph', title: '社交图谱', component: GraphPanel },
  { id: 'usage', title: '用量', component: UsagePanel },
  { id: 'aura', title: '真人玩家', component: AuraPanel },
];

export const panelById: Record<string, PanelDef> = Object.fromEntries(PANELS.map((p) => [p.id, p]));
