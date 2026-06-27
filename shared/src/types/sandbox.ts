import type { PersonaTraits } from './npc-profile.js';

/**
 * 沙盒（状态机干跑模式）对外快照 DTO：模拟器控制通道 → 编辑器后端 → renderer 面板。
 * 运行时态里的 Map/Set 在此摊平成数组/计数（可 JSON 序列化）；帖子带内联 trace 作"为什么"。
 * 临时态、无 DB——沙盒可弃、不碰 world.db。
 */

/** 沙盒起始态：fresh 空世界从零 / seed 从世界现有内容播种。 */
export type SandboxStartMode = 'fresh' | 'seed';

/** 一条关系边（摊平自 Map）。 */
export interface SandboxEdgeDto {
  otherId: number;
  affinity: number;
  salience: number;
}

/** 一条短记忆（只摘关键字段）。 */
export interface SandboxMemoryDto {
  type: string;
  at: number;
  from?: number;
  to?: number;
  sentiment?: string;
}

/** 一个 NPC 的内态视图。 */
export interface SandboxNpcDto {
  userId: number;
  handle: string;
  displayName: string;
  archetype: string;
  followers: number;
  factions: string[];
  alignment: { lawfulness: number; morality: number };
  persona: PersonaTraits;
  mood: { energy: number; valence: number; volatility: number; boredom: number; confidence: number };
  activity: { state: string; enteredAt: number; targetPostId?: string; targetUserId?: number };
  attention: { kind: string; id: string } | null;
  /** 关系边（按 |affinity|×salience 排序，便于面板取前几条）。 */
  relationships: SandboxEdgeDto[];
  memory: SandboxMemoryDto[];
  sceneSeen: Array<{ scene: string; count: number }>;
  agentBusy: boolean;
}

/** 一条帖（含注水后显示计数 + 内联 trace）。 */
export interface SandboxPostDto {
  id: string;
  authorId: number;
  authorName: string;
  text: string;
  shape: string;
  createdAt: number;
  replyToId?: string;
  rootId: string;
  scene?: string;
  mode?: string;
  sentiment?: string;
  /** 真实互动计数。 */
  likeCount: number;
  replyCount: number;
  /** 注水后显示计数（赞/转/浏览）。 */
  counts: { likes: number; reposts: number; views: number };
  trace?: { poolId: string; grammar: string; intent?: string; source?: string };
}

/** agent 循环的一步（assistant 文本 / 一次工具调用），供面板的 Cursor 式步骤查看器展示。 */
export interface SandboxAgentStepDto {
  step: number;
  role: 'assistant' | 'tool';
  content: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
}

/** 一次 pure_llm agent 运行的记录（最近若干次，供步骤查看器）。 */
export interface SandboxAgentRunDto {
  handle: string;
  displayName: string;
  /** 运行发生时的模拟时间。 */
  at: number;
  ok: boolean;
  steps: SandboxAgentStepDto[];
  actionsApplied: number;
  error?: string;
  tokens?: { input: number; output: number };
  /** agent 跑在哪个数据出口：沙盒干跑（内存）/ 活世界（HTTP API，M5-5）。缺省按沙盒。 */
  source?: 'sandbox' | 'live';
}

/** 一次沙盒世界快照。 */
export interface SandboxSnapshotDto {
  /** 是否已加载世界（未加载时其余字段为空）。 */
  loaded: boolean;
  worldId: string | null;
  startMode: SandboxStartMode;
  running: boolean;
  /** 播放速度（tick/秒）。 */
  speed: number;
  simTime: number;
  tick: number;
  npcs: SandboxNpcDto[];
  /** 最近若干条帖（最新在前，封顶）。 */
  posts: SandboxPostDto[];
  /** 最近事件日志行（最新在后，封顶）。 */
  log: string[];
  /** LLM 成品帖缓冲池各键余量。 */
  bufferLevels: Record<string, number>;
  /** LLM 是否就绪（data/llm-config.json 可用）。 */
  llmConfigured: boolean;
  /** LLM 路径是否启用（master 开关 × 就绪）。关时所有 LLM 路径 degrade 到确定性兜底。 */
  llmEnabled: boolean;
  /** 最近若干次 pure_llm agent 运行（最新在前，封顶）。 */
  agentRuns: SandboxAgentRunDto[];
}
