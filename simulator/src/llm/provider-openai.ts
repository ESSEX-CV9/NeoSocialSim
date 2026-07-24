import OpenAI from 'openai';
import { normalizeOpenAIBaseUrl, type LlmCallParams } from '@socialsim/shared';
import type { LLMProvider, LLMMessage, LLMResponse, ToolDefinition, ContentBlock, LlmImage } from './types.js';
import { toDataUrl, toStrictSchema } from './provider-util.js';

/**
 * openai 协议（chat-completions 兼容协议；DeepSeek 与各类网关/反代都走它）。
 * 能力按调用参数集提供：流式（增量聚合为完整响应，usage 经 stream_options.include_usage）、
 * 超时/重试（SDK 每请求选项，缺省 0 不重试）、采样参数、思考强度（reasoning_effort，枚举同形直传）、
 * strict 工具（function.strict + schema 变换）、图像（用户消息 image_url；工具结果附图转紧随其后的用户消息）。
 */
export class OpenAICompatProvider implements LLMProvider {
  private client: OpenAI;

  constructor(apiKey: string, baseURL?: string, headers?: Record<string, string>) {
    const base = normalizeOpenAIBaseUrl(baseURL); // 归一化到「含 /v1」，SDK 再接 /chat/completions（作者填带不带 /v1 都行）
    this.client = new OpenAI({
      apiKey,
      maxRetries: 0, // 重试统一由每请求选项按 call.maxRetries 控制
      ...(base ? { baseURL: base } : {}),
      ...(headers && Object.keys(headers).length ? { defaultHeaders: headers } : {}),
    });
  }

  async chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    const call: LlmCallParams = params.call ?? {};
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: params.system },
      ...params.messages.flatMap((m) => this.toOpenAIMessages(m)),
    ];

    const body: OpenAI.ChatCompletionCreateParamsNonStreaming = {
      model: params.model ?? 'deepseek-chat',
      max_tokens: params.maxTokens ?? call.maxOutputTokens ?? 2048,
      messages,
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t) => ({
              type: 'function' as const,
              function: {
                name: t.name,
                description: t.description,
                parameters: call.strictTools ? toStrictSchema(t.input_schema) : t.input_schema,
                ...(call.strictTools ? { strict: true } : {}),
              },
            })),
          }
        : {}),
      ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
      ...(call.topP !== undefined ? { top_p: call.topP } : {}),
      ...(call.reasoningEffort !== undefined ? { reasoning_effort: call.reasoningEffort } : {}),
    };

    const opts: { maxRetries: number; timeout?: number } = {
      maxRetries: call.maxRetries ?? 0,
      ...(call.timeoutMs ? { timeout: call.timeoutMs } : {}),
    };

    if (call.stream) return await this.chatStreaming(body, opts);

    const response = await this.client.chat.completions.create(body, opts);
    const choice = response.choices[0]!;
    return {
      content: this.fromChoice(choice.message.content, choice.message.tool_calls),
      stopReason: choice.finish_reason === 'tool_calls' ? 'tool_use' : 'end_turn',
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
      },
    };
  }

  /** 流式：增量聚合（文本拼接、tool_calls 按 index 组装、usage 取尾块），产出与非流式同形。 */
  private async chatStreaming(
    body: OpenAI.ChatCompletionCreateParamsNonStreaming,
    opts: { maxRetries: number; timeout?: number },
  ): Promise<LLMResponse> {
    const stream = await this.client.chat.completions.create(
      { ...body, stream: true, stream_options: { include_usage: true } },
      opts,
    );
    let text = '';
    const toolCalls = new Map<number, { id: string; name: string; args: string }>();
    let finish: string | null = null;
    let usage: OpenAI.CompletionUsage | undefined;
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.delta?.content) text += choice.delta.content;
      for (const tc of choice.delta?.tool_calls ?? []) {
        const cur = toolCalls.get(tc.index) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        toolCalls.set(tc.index, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const content: ContentBlock[] = [];
    if (text) content.push({ type: 'text', text });
    for (const tc of toolCalls.values()) {
      content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: JSON.parse(tc.args || '{}') });
    }
    return {
      content,
      stopReason: finish === 'tool_calls' || toolCalls.size > 0 ? 'tool_use' : 'end_turn',
      usage: { inputTokens: usage?.prompt_tokens ?? 0, outputTokens: usage?.completion_tokens ?? 0 },
    };
  }

  private fromChoice(
    text: string | null | undefined,
    toolCalls: OpenAI.ChatCompletionMessageToolCall[] | undefined,
  ): ContentBlock[] {
    const content: ContentBlock[] = [];
    if (text) content.push({ type: 'text', text });
    for (const tc of toolCalls ?? []) {
      if ('function' in tc) {
        content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: JSON.parse(tc.function.arguments || '{}') });
      }
    }
    return content;
  }

  private imageParts(images: LlmImage[]): OpenAI.ChatCompletionContentPartImage[] {
    return images
      .map((img) => toDataUrl(img))
      .filter((u): u is string => !!u)
      .map((url) => ({ type: 'image_url' as const, image_url: { url } }));
  }

  private toOpenAIMessages(msg: LLMMessage): OpenAI.ChatCompletionMessageParam[] {
    if (typeof msg.content === 'string') {
      return [{ role: msg.role, content: msg.content }];
    }

    if (msg.role === 'assistant') {
      const textParts = msg.content.filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text');
      const toolCalls = msg.content.filter((b): b is ContentBlock & { type: 'tool_use' } => b.type === 'tool_use');
      return [
        {
          role: 'assistant',
          content: textParts.map((b) => b.text).join('\n') || null,
          ...(toolCalls.length
            ? {
                tool_calls: toolCalls.map((tc) => ({
                  id: tc.id,
                  type: 'function' as const,
                  function: { name: tc.name, arguments: JSON.stringify(tc.input) },
                })),
              }
            : {}),
        },
      ];
    }

    // user 消息：每个 tool_result 各成一条 'tool' 消息（多工具调用缺一不可，否则 API 400）；
    // 工具结果的附图 chat-completions 不支持进 tool 消息，转紧随其后的用户消息（语义等价）。
    const out: OpenAI.ChatCompletionMessageParam[] = [];
    const toolResults = msg.content.filter((b): b is ContentBlock & { type: 'tool_result' } => b.type === 'tool_result');
    if (toolResults.length > 0) {
      const trailingImages: LlmImage[] = [];
      for (const tr of toolResults) {
        out.push({ role: 'tool', tool_call_id: tr.tool_use_id, content: tr.content });
        if (tr.images?.length) trailingImages.push(...tr.images);
      }
      if (trailingImages.length) {
        out.push({
          role: 'user',
          content: [{ type: 'text' as const, text: '（上面工具结果的附图）' }, ...this.imageParts(trailingImages)],
        });
      }
      return out;
    }

    const texts = msg.content.filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text');
    const images = msg.content.filter((b): b is ContentBlock & { type: 'image' } => b.type === 'image');
    if (images.length) {
      return [
        {
          role: 'user',
          content: [
            ...texts.map((b) => ({ type: 'text' as const, text: b.text })),
            ...this.imageParts(images.map((b) => b.image)),
          ],
        },
      ];
    }
    return [{ role: 'user', content: texts.map((b) => b.text).join('\n') }];
  }
}
