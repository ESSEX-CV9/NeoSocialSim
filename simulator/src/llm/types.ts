import type { LlmCallParams } from '@socialsim/shared';

export interface LLMMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

/** 图像载荷：base64 或 URL 二选一（google 协议收到 URL 会自行抓取转 base64）。 */
export interface LlmImage {
  mimeType?: string;
  /** base64 数据（无 data: 前缀）。 */
  data?: string;
  url?: string;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; image: LlmImage }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  /** 工具结果：文本 + 可选附图（anthropic 原生进 tool_result；openai/google 协议转紧随其后的用户消息）。 */
  | { type: 'tool_result'; tool_use_id: string; content: string; images?: LlmImage[] }
  /**
   * 协议私有块的原样透传（如 anthropic 自适应思考的 thinking 块——工具循环里必须原样回传，
   * 删改会被 API 拒）。同一次 agent 循环只用同一 provider，跨协议不消费、序列化时忽略。
   */
  | { type: 'passthrough'; raw: unknown };

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface LLMResponse {
  content: ContentBlock[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | string;
  usage: { inputTokens: number; outputTokens: number };
}

export interface LLMProvider {
  chat(params: {
    system: string;
    messages: LLMMessage[];
    tools?: ToolDefinition[];
    /** 业务上限（调用环节传入，优先于 call.maxOutputTokens）。 */
    maxTokens?: number;
    model?: string;
    /** 调用参数集（流式/超时/重试/采样/思考/strict，registry 按供应商+模型合并后注入）。 */
    call?: LlmCallParams;
  }): Promise<LLMResponse>;
}
