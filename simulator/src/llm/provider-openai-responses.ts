import OpenAI from 'openai';
import { normalizeOpenAIBaseUrl, type LlmCallParams } from '@socialsim/shared';
import type { LLMProvider, LLMMessage, LLMResponse, ContentBlock, LlmImage } from './types.js';
import { toDataUrl, toStrictSchema } from './provider-util.js';

/**
 * openai-responses 协议（OpenAI 新版 Responses API，POST /v1/responses；与 chat-completions 兼容协议并存，
 * 按服务方支持二选一）。能力按调用参数集提供：流式（收事件流、取 completed 事件的完整响应，产出与非流式同形）、
 * 超时/重试（SDK 每请求选项，缺省 0 不重试）、采样参数、思考强度（reasoning.effort，枚举同形直传）、
 * strict 工具（函数工具 strict 字段 + schema 变换）、图像（用户消息 input_image；工具结果附图转紧随其后的用户消息）。
 *
 * 思考模型专项：会话按 store:false 无状态使用，请求 include reasoning.encrypted_content——
 * 响应里的 reasoning 条目经 passthrough 块原样回传（工具循环里 function_call 必须跟着它的 reasoning 条目，
 * 丢弃会被 API 拒），机制与 anthropic thinking 块相同。
 */
export class OpenAIResponsesProvider implements LLMProvider {
  private client: OpenAI;

  constructor(apiKey: string, baseURL?: string, headers?: Record<string, string>) {
    const base = normalizeOpenAIBaseUrl(baseURL); // 归一化到「含 /v1」，SDK 再接 /responses（作者填带不带 /v1 都行）
    this.client = new OpenAI({
      apiKey,
      maxRetries: 0, // 重试统一由每请求选项按 call.maxRetries 控制
      ...(base ? { baseURL: base } : {}),
      ...(headers && Object.keys(headers).length ? { defaultHeaders: headers } : {}),
    });
  }

  async chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    const call: LlmCallParams = params.call ?? {};
    const body: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
      model: params.model ?? 'gpt-5-mini',
      instructions: params.system,
      input: params.messages.flatMap((m) => this.toInputItems(m)),
      max_output_tokens: params.maxTokens ?? call.maxOutputTokens ?? 2048,
      // 无状态使用：历史由本地维护；带回加密思考内容使 reasoning 条目可跨轮回传
      store: false,
      include: ['reasoning.encrypted_content'],
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t): OpenAI.Responses.FunctionTool => ({
              type: 'function',
              name: t.name,
              description: t.description,
              parameters: call.strictTools ? toStrictSchema(t.input_schema) : t.input_schema,
              strict: call.strictTools === true,
            })),
          }
        : {}),
      ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
      ...(call.topP !== undefined ? { top_p: call.topP } : {}),
      ...(call.reasoningEffort !== undefined ? { reasoning: { effort: call.reasoningEffort as OpenAI.ReasoningEffort } } : {}),
    };

    const opts: { maxRetries: number; timeout?: number } = {
      maxRetries: call.maxRetries ?? 0,
      ...(call.timeoutMs ? { timeout: call.timeoutMs } : {}),
    };

    const response = call.stream
      ? await this.streamToFinal(body, opts)
      : await this.client.responses.create(body, opts);
    return this.fromResponse(response);
  }

  /** 流式：收事件流、取 completed/incomplete 事件携带的完整响应（长产出不被网关掐断；产出与非流式同形）。 */
  private async streamToFinal(
    body: OpenAI.Responses.ResponseCreateParamsNonStreaming,
    opts: { maxRetries: number; timeout?: number },
  ): Promise<OpenAI.Responses.Response> {
    const stream = await this.client.responses.create({ ...body, stream: true }, opts);
    let final: OpenAI.Responses.Response | null = null;
    for await (const event of stream) {
      if (event.type === 'response.completed' || event.type === 'response.incomplete') final = event.response;
      else if (event.type === 'response.failed') {
        const err = event.response.error;
        throw new Error(`responses 流式失败：${err?.code ?? ''} ${err?.message ?? '未知错误'}`);
      }
    }
    if (!final) throw new Error('responses 流式结束但未收到完整响应事件');
    return final;
  }

  /** 输出条目 → 内容块：message→text、function_call→tool_use（id=call_id）、reasoning 等其余条目→passthrough 原样回传。 */
  private fromResponse(response: OpenAI.Responses.Response): LLMResponse {
    const content: ContentBlock[] = [];
    let hasToolUse = false;
    for (const item of response.output) {
      if (item.type === 'message') {
        for (const part of item.content) {
          if (part.type === 'output_text' && part.text) content.push({ type: 'text', text: part.text });
          else if (part.type === 'refusal' && part.refusal) content.push({ type: 'text', text: part.refusal });
        }
      } else if (item.type === 'function_call') {
        hasToolUse = true;
        content.push({ type: 'tool_use', id: item.call_id, name: item.name, input: JSON.parse(item.arguments || '{}') });
      } else {
        content.push({ type: 'passthrough', raw: item });
      }
    }
    return {
      content,
      stopReason: hasToolUse
        ? 'tool_use'
        : response.incomplete_details?.reason === 'max_output_tokens'
          ? 'max_tokens'
          : 'end_turn',
      usage: { inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 },
    };
  }

  private imageParts(images: LlmImage[]): OpenAI.Responses.ResponseInputImage[] {
    return images
      .map((img) => toDataUrl(img))
      .filter((u): u is string => !!u)
      .map((url) => ({ type: 'input_image' as const, detail: 'auto' as const, image_url: url }));
  }

  /** 内部消息 → Responses input 条目。块顺序保持原样（reasoning 条目必须先于它的 function_call）。 */
  private toInputItems(msg: LLMMessage): OpenAI.Responses.ResponseInputItem[] {
    if (typeof msg.content === 'string') {
      return [{ role: msg.role, content: msg.content }];
    }

    if (msg.role === 'assistant') {
      const out: OpenAI.Responses.ResponseInputItem[] = [];
      for (const b of msg.content) {
        if (b.type === 'passthrough') out.push(b.raw as OpenAI.Responses.ResponseInputItem);
        else if (b.type === 'text') out.push({ role: 'assistant', content: b.text });
        else if (b.type === 'tool_use') {
          out.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input) });
        }
      }
      return out;
    }

    // user 消息：tool_result → function_call_output（不支持图像，附图转紧随其后的用户消息，语义等价）
    const out: OpenAI.Responses.ResponseInputItem[] = [];
    const toolResults = msg.content.filter((b): b is ContentBlock & { type: 'tool_result' } => b.type === 'tool_result');
    if (toolResults.length > 0) {
      const trailingImages: LlmImage[] = [];
      for (const tr of toolResults) {
        out.push({ type: 'function_call_output', call_id: tr.tool_use_id, output: tr.content });
        if (tr.images?.length) trailingImages.push(...tr.images);
      }
      if (trailingImages.length) {
        out.push({
          role: 'user',
          content: [{ type: 'input_text' as const, text: '（上面工具结果的附图）' }, ...this.imageParts(trailingImages)],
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
            ...texts.map((b) => ({ type: 'input_text' as const, text: b.text })),
            ...this.imageParts(images.map((b) => b.image)),
          ],
        },
      ];
    }
    return [{ role: 'user', content: texts.map((b) => b.text).join('\n') }];
  }
}
