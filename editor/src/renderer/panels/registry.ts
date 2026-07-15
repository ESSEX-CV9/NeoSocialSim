import { OverviewPanel } from './OverviewPanel.js';
import { ConsolePanel } from './ConsolePanel.js';
import { TimelinePanel } from './TimelinePanel.js';
import { InspectorPanel } from './InspectorPanel.js';
import { ContentPoolPanel } from './ContentPoolPanel.js';
import { PreviewerPanel } from './PreviewerPanel.js';
import { NpcDesignerPanel } from './NpcDesignerPanel.js';
import { PromptPreviewPanel } from './PromptPreviewPanel.js';
import { VariablesPanel } from './VariablesPanel.js';
import { LlmConfigPanel } from './LlmConfigPanel.js';
import { LlmRolesPanel } from './LlmRolesPanel.js';
import { AgentRunsPanel } from './AgentRunsPanel.js';
import { AgentPromptsPanel } from './AgentPromptsPanel.js';
import { InventoryPanel } from './InventoryPanel.js';
import { RosterPanel } from './RosterPanel.js';
import { TopicsPanel } from './TopicsPanel.js';
import { FactionsPanel } from './FactionsPanel.js';
import { ParamsTuningPanel } from './ParamsTuningPanel.js';
import { StatsPanel } from './StatsPanel.js';
import { MediaLibraryPanel } from './MediaLibraryPanel.js';
import { GraphPanel } from './GraphPanel.js';
import { UsagePanel } from './UsagePanel.js';
import { LorePanel } from './LorePanel.js';
import { AuraPanel } from './AuraPanel.js';
import { HistoryBackfillPanel } from './HistoryBackfillPanel.js';
import { ControlCenterPanel } from './ControlCenterPanel.js';
import { ServiceLogsPanel } from './ServiceLogsPanel.js';
import { WorldManagerPanel } from './WorldManagerPanel.js';
import { AppSettingsPanel } from './AppSettingsPanel.js';
import type { PanelComponent } from './types.js';

/**
 * 面板注册表：只登记已实现的面板（换格下拉与搭世界枢纽从此取）。
 * 待建的能力不在此摆空入口——由工作区/枢纽定义的 coming 字段做「待建」引导（见 workspaces.ts / WorldSetupHub）。
 */
export interface PanelDef {
  id: string;
  /** i18n 键（在 i18n/messages.ts）——渲染处用 t(title) 解析，不放字面文案。 */
  title: string;
  component: PanelComponent;
  /** i18n 键：一句话大白话说明（悬停面板标题栏的 ⓘ 显示在底部 Info 栏；不写技术黑话）。 */
  info: string;
}

export const PANELS: PanelDef[] = [
  { id: 'overview', title: 'panel.overview.title', component: OverviewPanel, info: 'panel.overview.info' },
  { id: 'console', title: 'panel.console.title', component: ConsolePanel, info: 'panel.console.info' },
  { id: 'timeline', title: 'panel.timeline.title', component: TimelinePanel, info: 'panel.timeline.info' },
  { id: 'inspector', title: 'panel.inspector.title', component: InspectorPanel, info: 'panel.inspector.info' },
  { id: 'npc', title: 'panel.npc.title', component: NpcDesignerPanel, info: 'panel.npc.info' },
  { id: 'pools', title: 'panel.pools.title', component: ContentPoolPanel, info: 'panel.pools.info' },
  { id: 'preview', title: 'panel.preview.title', component: PreviewerPanel, info: 'panel.preview.info' },
  { id: 'prompt-preview', title: 'panel.prompt-preview.title', component: PromptPreviewPanel, info: 'panel.prompt-preview.info' },
  { id: 'variables', title: 'panel.variables.title', component: VariablesPanel, info: 'panel.variables.info' },
  { id: 'lore', title: 'panel.lore.title', component: LorePanel, info: 'panel.lore.info' },
  { id: 'llm', title: 'panel.llm.title', component: LlmConfigPanel, info: 'panel.llm.info' },
  { id: 'llm-roles', title: 'panel.llm-roles.title', component: LlmRolesPanel, info: 'panel.llm-roles.info' },
  { id: 'agent-runs', title: 'panel.agent-runs.title', component: AgentRunsPanel, info: 'panel.agent-runs.info' },
  { id: 'agent-prompts', title: 'panel.agent-prompts.title', component: AgentPromptsPanel, info: 'panel.agent-prompts.info' },
  { id: 'inventory', title: 'panel.inventory.title', component: InventoryPanel, info: 'panel.inventory.info' },
  { id: 'roster', title: 'panel.roster.title', component: RosterPanel, info: 'panel.roster.info' },
  { id: 'topics', title: 'panel.topics.title', component: TopicsPanel, info: 'panel.topics.info' },
  { id: 'factions', title: 'panel.factions.title', component: FactionsPanel, info: 'panel.factions.info' },
  { id: 'params-tuning', title: 'panel.params-tuning.title', component: ParamsTuningPanel, info: 'panel.params-tuning.info' },
  { id: 'stats', title: 'panel.stats.title', component: StatsPanel, info: 'panel.stats.info' },
  { id: 'media', title: 'panel.media.title', component: MediaLibraryPanel, info: 'panel.media.info' },
  { id: 'graph', title: 'panel.graph.title', component: GraphPanel, info: 'panel.graph.info' },
  { id: 'usage', title: 'panel.usage.title', component: UsagePanel, info: 'panel.usage.info' },
  { id: 'aura', title: 'panel.aura.title', component: AuraPanel, info: 'panel.aura.info' },
  { id: 'history', title: 'panel.history.title', component: HistoryBackfillPanel, info: 'panel.history.info' },
  { id: 'control-center', title: 'panel.control-center.title', component: ControlCenterPanel, info: 'panel.control-center.info' },
  { id: 'service-logs', title: 'panel.service-logs.title', component: ServiceLogsPanel, info: 'panel.service-logs.info' },
  { id: 'world-manager', title: 'panel.world-manager.title', component: WorldManagerPanel, info: 'panel.world-manager.info' },
  { id: 'app-settings', title: 'panel.app-settings.title', component: AppSettingsPanel, info: 'panel.app-settings.info' },
];

export const panelById: Record<string, PanelDef> = Object.fromEntries(PANELS.map((p) => [p.id, p]));

/**
 * 不依赖「活动世界」的面板：运维（主页/世界管理/设置/服务日志）、实例级配置（LLM/用量）、
 * 以及不需要世界数据的引导页（世界总览进度清单）。其余面板都在展示/编辑某个具体世界的数据，
 * 没有活动世界时应显示「无世界」空状态而非报错（见 shell/DockLayout EditorPanelHost）。
 */
export const WORLD_INDEPENDENT_PANELS = new Set<string>([
  'overview',
  'control-center',
  'world-manager',
  'app-settings',
  'service-logs',
  'llm',
  'llm-roles',
  'usage',
]);

/** 该面板是否需要一个活动世界才能工作。 */
export function panelNeedsWorld(panelId: string): boolean {
  return !WORLD_INDEPENDENT_PANELS.has(panelId);
}
