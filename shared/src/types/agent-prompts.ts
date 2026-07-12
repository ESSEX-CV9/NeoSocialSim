/**
 * Agent 提示词作者覆盖配置（设计 docs/llm-layer/m5-agent-prompt-authoring.md）。
 *
 * 作者能改每一类 agent 的提示词而不碰代码：覆盖静态块、在任意块前后插入、重排块顺序、覆盖工具说明文字、
 * 配置预填充。三层就近覆盖：代码内置默认 < 全局 data/global-config/agent-prompts.json < 世界级
 * data/worlds/<id>/agent-prompts.json，合并粒度到每块每字段 / 每工具。
 *
 * agent 上下文 id（RP 两条代码路径各算一个；系统提示词侧 rp 与 rp_round 共用 'rp' 键）：
 *   'ca' | 'rp' | 'rp_round' | 'status' | 'life' | 'batch' | 'reply_batch' | 'story'
 */

/** 一块的覆盖：override 仅静态块生效（动态块只能前后插入）。 */
export interface AgentBlockOverride {
  /** 整块替换正文（仅静态块）。 */
  override?: string;
  /** 该块正文前插入。 */
  before?: string;
  /** 该块正文后插入。 */
  after?: string;
}

/** 一个工具的覆盖：改说明文字 + 启用/禁用（参数 schema 是执行契约不可改）。 */
export interface AgentToolOverride {
  description?: string;
  /** false = 作者关掉该工具（从该 agent 的工具面移除）；缺省/true = 启用。核心工具（CORE_TOOLS）不可关。 */
  enabled?: boolean;
}

/** 某 agent 上下文的全部覆盖。 */
export interface AgentPromptOverride {
  /** 重排块顺序（system / user 各一条；只允许重排已有键，未列出的按内置顺序接在末尾）。 */
  order?: { system?: string[]; user?: string[] };
  /** 逐块覆盖（键 = 块的稳定键）。 */
  blocks?: Record<string, AgentBlockOverride>;
  /** 逐工具覆盖（键 = 工具名）。 */
  tools?: Record<string, AgentToolOverride>;
  /** 预填充：预先写好回答开头，模型顺着往下写（渠道不支持续写时优雅降级为软指令）。 */
  prefill?: string;
  /** FIM 留位（本轮不启用，见设计末节）。 */
  fim?: { prefix?: string; suffix?: string };
}

/** 覆盖配置文件（全局与世界级同构）。 */
export interface AgentPromptsFile {
  version: number;
  agents: Record<string, AgentPromptOverride>;
}

/** agent 上下文 id 闭集。 */
export const AGENT_PROMPT_IDS = ['ca', 'rp', 'rp_round', 'dm_round', 'status', 'life', 'batch', 'reply_batch', 'story'] as const;
export type AgentPromptId = (typeof AGENT_PROMPT_IDS)[number];

/**
 * 核心工具（清单 #17，用户拍板「只锁产出工具」）：每个 agent「没了就干不成活」的产出工具，作者不可关，
 * 防止把 agent 误配成空转。其余工具（检索 / 媒体 / 赞 / 关注 / 转发 / 意向 / 研究等）作者可自由开关。
 * 编辑器据此锁勾选、模拟器据此在解析层剥掉对核心工具的禁用（手改 JSON 也炸不了）。
 */
export const CORE_TOOLS: Record<string, readonly string[]> = {
  rp_round: ['submit_post', 'submit_reply', 'submit_quote', 'decline'],
  dm_round: ['send_dm', 'decline'],
  status: ['emit_param_ops'],
  batch: ['submit_inventory', 'submit_package'],
  reply_batch: ['submit_replies'],
  story: ['add_narrative_event'],
  // ca / life / rp（半 LLM 只有媒体助手）无锁定工具——全可关。
};

/** 该 agent 的某工具是不是核心（不可关）。 */
export function isCoreTool(agentId: string, toolName: string): boolean {
  return (CORE_TOOLS[agentId] ?? []).includes(toolName);
}

// ─── 覆盖面板用的块结构 schema（模拟器按内置默认块产出，编辑器面板列「默认」列）───

/** 一块的元信息 + 内置默认正文（静态块有默认文、动态块为空=数据驱动）。 */
export interface AgentPromptBlockMeta {
  key: string;
  label: string;
  kind: 'static' | 'dynamic';
  stream: 'system' | 'user';
  /** 静态块的内置默认正文；动态块为 ''（正文运行时由数据组装，只能前后插入）。 */
  defaultText: string;
}

/** 一个工具的元信息 + 内置默认说明。 */
export interface AgentPromptToolMeta {
  name: string;
  description: string;
  /** 核心工具（不可关，见 CORE_TOOLS）。面板据此锁勾选。 */
  core?: boolean;
}

/** 一个 agent 上下文的块与工具结构。 */
export interface AgentPromptContextSchema {
  id: string;
  label: string;
  /** 面板提示（如 rp_round 系统提示词共用 rp）。 */
  note?: string;
  blocks: AgentPromptBlockMeta[];
  tools: AgentPromptToolMeta[];
}

/** 全部 agent 上下文的完整结构（控制口回传，编辑器面板消费）。 */
export interface AgentPromptSchema {
  agents: AgentPromptContextSchema[];
}
