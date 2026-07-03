import Anthropic from '@anthropic-ai/sdk';
import type { LlmCallParams } from '@socialsim/shared';
import type { LLMProvider, LLMMessage, LLMResponse, ToolDefinition, ContentBlock } from './types.js';
import { anthropicEffort, toStrictSchema } from './provider-util.js';

/**
 * anthropic 协议（设计 docs/llm-layer/m5-llm-provider-config.md §2）。
 * 能力按调用参数集提供：流式（SDK stream + finalMessage 聚合）、超时/重试（SDK 每请求选项，
 * 缺省 0 不重试）、采样参数、思考强度（adaptive + output_config.effort——budget_tokens 已废弃）、
 * strict 工具（tool.strict + schema 变换，无 beta 头）、图像块（用户消息与 tool_result 原生支持）。
 * 思考块经 passthrough 原样回传（工具循环里删改 thinking 块会被 API 拒）。
 */
export class ClaudeProvider implements LLMProvider {
  private client: Anthropic;

  constructor(apiKey: string, baseURL?: string, headers?: Record<string, string>) {
    this.client = new Anthropic({
      apiKey,
      maxRetries: 0, // 重试统一由每请求选项按 call.maxRetries 控制
      ...(baseURL ? { baseURL } : {}),
      ...(headers && Object.keys(headers).length ? { defaultHeaders: headers } : {}),
    });
  }

  async chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    const call: LlmCallParams = params.call ?? {};
    const effort = call.reasoningEffort !== undefined ? anthropicEffort(call.reasoningEffort) : undefined;

    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: params.model ?? 'claude-sonnet-4-6',
      max_tokens: params.maxTokens ?? call.maxOutputTokens ?? 2048,
      system: params.system,
      messages: params.messages.map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : m.content.flatMap((b) => this.toAnthropicBlock(b)),
      })),
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: (call.strictTools ? toStrictSchema(t.input_schema) : t.input_schema) as Anthropic.Tool.InputSchema,
              ...(call.strictTools ? { strict: true } : {}),
            })),
          }
        : {}),
      ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
      ...(call.topP !== undefined ? { top_p: call.topP } : {}),
      // 思考：作者设了强度才配置；none=显式关闭；其余走 adaptive + effort
      ...(effort === null
        ? { thinking: { type: 'disabled' } as Anthropic.ThinkingConfigParam }
        : effort !== undefined
          ? { thinking: { type: 'adaptive' } as Anthropic.ThinkingConfigParam, output_config: { effort } }
          : {}),
    };

    const opts: { maxRetries: number; timeout?: number } = {
      maxRetries: call.maxRetries ?? 0,
      ...(call.timeoutMs ? { timeout: call.timeoutMs } : {}),
    };

    const response = call.stream
      ? await this.client.messages.stream(body, opts).finalMessage()
      : await this.client.messages.create(body, opts);

    return {
      content: response.content.map((b) => this.fromAnthropicBlock(b)).filter((b): b is ContentBlock => b !== null),
      stopReason: response.stop_reason ?? 'end_turn',
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };
  }

  private toAnthropicBlock(block: ContentBlock): Anthropic.ContentBlockParam[] {
    switch (block.type) {
      case 'text':
        return [{ type: 'text', text: block.text }];
      case 'image': {
        const source: Anthropic.ImageBlockParam['source'] | null = block.image.url
          ? { type: 'url', url: block.image.url }
          : block.image.data
            ? { type: 'base64', media_type: (block.image.mimeType ?? 'image/jpeg') as 'image/jpeg', data: block.image.data }
            : null;
        return source ? [{ type: 'image', source }] : [];
      }
      case 'tool_use':
        return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
      case 'tool_result': {
        // 附图原生进 tool_result 的内容数组
        const content: Anthropic.ToolResultBlockParam['content'] = block.images?.length
          ? [
              { type: 'text' as const, text: block.content },
              ...block.images.flatMap((img): Anthropic.ImageBlockParam[] => {
                if (img.url) return [{ type: 'image', source: { type: 'url', url: img.url } }];
                if (img.data) return [{ type: 'image', source: { type: 'base64', media_type: (img.mimeType ?? 'image/jpeg') as 'image/jpeg', data: img.data } }];
                return [];
              }),
            ]
          : block.content;
        return [{ type: 'tool_result', tool_use_id: block.tool_use_id, content }];
      }
      case 'passthrough':
        return [block.raw as Anthropic.ContentBlockParam];
    }
  }

  private fromAnthropicBlock(block: Anthropic.ContentBlock): ContentBlock | null {
    if (block.type === 'text') return { type: 'text', text: block.text };
    if (block.type === 'tool_use') return { type: 'tool_use', id: block.id, name: block.name, input: block.input as Record<string, unknown> };
    // thinking / redacted_thinking 等原样透传（回传时不得删改）；其余未知块丢弃
    if (block.type === 'thinking' || block.type === 'redacted_thinking') return { type: 'passthrough', raw: block };
    return null;
  }
}
