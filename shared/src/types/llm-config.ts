/**
 * LLM 配置文件契约（`data/llm-config.json`，实例级、不入 git）。
 * 三方共用：server admin 读写（编辑器 LLM 配置面板经其代理）、simulator 直读消费。
 *
 * 「调用环节（role）」：模拟器里每一类要调大模型的工作。每个环节可各自指定用哪档模型，
 * 或直指某提供商的某个具体模型——作者由此把贵模型花在刀刃上（如回写判断用便宜档、
 * 主角发帖用最强模型）。
 */

/** 调用环节 id。将来 GM 调度、批量生成等环节加入即在此扩展。 */
export type LlmRoleId = 'ca' | 'rp' | 'status' | 'life';

export interface LlmRoleMeta {
  id: LlmRoleId;
  /** 面板显示名（大白话）。 */
  name: string;
  /** 这一环节是干嘛的（面板说明用）。 */
  description: string;
  /** 配置未指定该环节时用的档位。 */
  defaultChoice: 'high' | 'low';
}

/** 全部调用环节及其默认档。回写是高频小判断按成本分层默认低档；备料/内容生成/生活线推演默认高档（推演是全系统连续性的源头）。 */
export const LLM_ROLES: LlmRoleMeta[] = [
  { id: 'ca', name: '备料', description: '生成内容前帮写手找资料：读时间线等上下文，整理成材料', defaultChoice: 'high' },
  { id: 'rp', name: '内容生成', description: '扮演角色写出帖子/回复（提示词预览的「真跑一次」也走这一环节）', defaultChoice: 'high' },
  { id: 'status', name: '状态回写', description: '判断发生的事对角色心理的影响，产出参数调整', defaultChoice: 'low' },
  { id: 'life', name: '生活线推演', description: '按模拟时间推进角色的线下生活叙事，并排当天的发帖意向', defaultChoice: 'high' },
];

export type LlmProviderSource = 'anthropic' | 'google' | 'openai' | 'deepseek';

export interface LlmProviderEntry {
  id: string;
  name: string;
  source: LlmProviderSource;
  baseUrl: string;
  apiKey: string;
  models: string[];
}

/**
 * `data/llm-config.json` 的完整形态。`highModel` / `lowModel` 为 `'提供商id|模型id'` 引用；
 * `roles` 每项取值 `'high'` / `'low'`（用全局档位）或 `'提供商id|模型id'`（直指具体模型），
 * 缺省环节用 `LLM_ROLES` 的 defaultChoice。
 */
export interface LlmConfigFile {
  providers: LlmProviderEntry[];
  highModel: string;
  lowModel: string;
  roles?: Partial<Record<LlmRoleId, string>>;
}
