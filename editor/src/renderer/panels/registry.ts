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
import { HistoryBackfillPanel } from './HistoryBackfillPanel.js';
import type { PanelComponent } from './types.js';

/**
 * 面板注册表：只登记已实现的面板（换格下拉与搭世界枢纽从此取）。
 * 待建的能力不在此摆空入口——由工作区/枢纽定义的 coming 字段做「待建」引导（见 workspaces.ts / WorldSetupHub）。
 */
export interface PanelDef {
  id: string;
  title: string;
  component: PanelComponent;
  /** 一句话大白话说明（悬停面板标题栏的 ⓘ 显示在底部 Info 栏；不写技术黑话）。 */
  info: string;
}

export const PANELS: PanelDef[] = [
  { id: 'overview', title: '世界总览', component: OverviewPanel, info: '世界总览：这个世界建到哪一步了、下一步该干嘛，从这儿开始。' },
  { id: 'console', title: '控制台', component: ConsolePanel, info: '控制台：起停模拟器、调时钟快慢、快进时间；看模拟器现在在跑哪个世界。' },
  { id: 'timeline', title: '时间轴', component: TimelinePanel, info: '时间轴：这个世界所有帖子和互动按时间排开；点空白处能给角色补历史帖或排未来帖。' },
  { id: 'inspector', title: '检视器', component: InspectorPanel, info: '检视器：点一条帖或一段剧情，看它背后的来龙去脉（谁发的、为什么这么发）。' },
  { id: 'npc', title: 'NPC 设计器', component: NpcDesignerPanel, info: 'NPC 设计器：一个个把角色建出来——身份、数值、人设、各状态下怎么说话。' },
  { id: 'pools', title: '内容池', component: ContentPoolPanel, info: '内容池：写一批可复用的句子模板，模拟器给没有内心的角色拼日常帖用。' },
  { id: 'preview', title: '预览器', component: PreviewerPanel, info: '预览器：给一个内容池即时拼几条出来看看长什么样。' },
  { id: 'prompt-preview', title: '提示词预览', component: PromptPreviewPanel, info: '提示词预览：给角色设一组状态，实时看拼给大模型的完整提示词长什么样。' },
  { id: 'bridge', title: '下行桥编辑', component: BridgePanel, info: '下行桥：设定角色在不同心情/关系下用什么口吻说话（数值怎么翻译成语气）。' },
  { id: 'lore', title: '设定文档', component: LorePanel, info: '设定文档：这个世界的背景资料，喂给大模型当世界观参考。' },
  { id: 'llm', title: 'LLM 配置', component: LlmConfigPanel, info: 'LLM 配置：接入模型服务、各环节用哪个模型、填价格和预算。' },
  { id: 'agent-runs', title: 'Agent 记录', component: AgentRunsPanel, info: 'Agent 记录：回放大模型每次都干了什么（备料、写帖、推演生活线…），排查用。' },
  { id: 'agent-prompts', title: 'Agent 提示词', component: AgentPromptsPanel, info: 'Agent 提示词：改大模型各类任务的默认指令（跨世界通用），高级用法。' },
  { id: 'inventory', title: '库存', component: InventoryPanel, info: '库存：模拟器照话题预写、攒着待发的内容；点开看攒了些什么。' },
  { id: 'roster', title: '人口册', component: RosterPanel, info: '人口册：世界里那些没有内心的"路人面孔"账号；新闻号等固定面孔在这声明。' },
  { id: 'topics', title: '话题', component: TopicsPanel, info: '话题：这个世界大家聊些什么——每个话题的背景、常见看法、说话习惯、例帖。' },
  { id: 'factions', title: '派系与对立', component: FactionsPanel, info: '派系与对立：角色分哪些圈子、哪些圈子互相看不顺眼。' },
  { id: 'tuning', title: '确定性调参', component: TuningPanel, info: '确定性调参：模拟器各种旋钮的数值（衰减、概率、阈值…），可按世界覆盖。' },
  { id: 'stats', title: '数据统计', component: StatsPanel, info: '数据统计：这个世界现在有多少账号、帖子、互动，谁最活跃。' },
  { id: 'params', title: '参数定义', component: ParamsPanel, info: '参数定义：角色身上有哪些数值维度（心情、自信…）以及它们怎么运作。' },
  { id: 'media', title: '媒体库', component: MediaLibraryPanel, info: '媒体库：这个世界所有账号发过的图片视频，一处总览。' },
  { id: 'graph', title: '社交图谱', component: GraphPanel, info: '社交图谱：谁关注谁连成的网；圈越大粉丝越多，点一个跳到建角色。' },
  { id: 'usage', title: '用量', component: UsagePanel, info: '用量：大模型花了多少钱、各家预算用到哪了、按模型和环节拆开看。' },
  { id: 'aura', title: '真人玩家', component: AuraPanel, info: '真人玩家：给真人玩家建账号、进去玩、编设定档，调世界怎么对待他发的帖。' },
  { id: 'history', title: '铺历史', component: HistoryBackfillPanel, info: '铺历史：开新世界时用大模型按话题批量生成过去的帖子，把时间线填满。' },
];

export const panelById: Record<string, PanelDef> = Object.fromEntries(PANELS.map((p) => [p.id, p]));
