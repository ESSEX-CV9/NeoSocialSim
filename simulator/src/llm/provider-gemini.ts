import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration, type GenerateContentResponse, type Part, type Schema } from '@google/genai';
import type { LlmCallParams } from '@socialsim/shared';
import type { LLMProvider, LLMMessage, LLMResponse, ToolDefinition, ContentBlock, LlmImage } from './types.js';
import { fetchImageAsBase64, googleThinkingLevel, withRetry } from './provider-util.js';

/**
 * google 协议（Gemini generateContent）。
 * 能力按调用参数集提供：流式（generateContentStream 聚合）、超时（AbortSignal.timeout）/
 * 重试（SDK 无内置，走手动重试环）、采样参数、思考强度（thinkingConfig：none=预算 0，其余 thinkingLevel，
 * xhigh 封顶 HIGH）、图像（inlineData——URL 图先取回转 base64）。strict 工具 google 不支持，配置忽略。
 * 工具 schema 转换支持 object/array 嵌套与 enum（原实现只映射标量、数组参数被错映射为 STRING 的缺陷已修）。
 */
export class GeminiProvider implements LLMProvider {
  private client: GoogleGenAI;

  constructor(apiKey: string, baseURL?: string, headers?: Record<string, string>) {
    const httpOptions = {
      ...(baseURL ? { baseUrl: baseURL } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
    };
    this.client = new GoogleGenAI(Object.keys(httpOptions).length ? { apiKey, httpOptions } : { apiKey });
  }

  async chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    const call: LlmCallParams = params.call ?? {};
    const contents: Content[] = [];
    for (const m of params.messages) contents.push(await this.toGeminiContent(m));

    const level = call.reasoningEffort !== undefined ? googleThinkingLevel(call.reasoningEffort) : undefined;
    const baseConfig: Record<string, unknown> = {
      systemInstruction: params.system,
      maxOutputTokens: params.maxTokens ?? call.maxOutputTokens ?? 2048,
      ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
      ...(call.topP !== undefined ? { topP: call.topP } : {}),
      ...(level === null
        ? { thinkingConfig: { thinkingBudget: 0 } }
        : level !== undefined
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel[level] } }
          : {}),
      ...(params.tools?.length ? { tools: [{ functionDeclarations: params.tools.map((t) => this.toFunctionDecl(t)) }] } : {}),
    };
    const model = params.model ?? 'gemini-2.5-flash';

    // 超时按次生效（重试的每一次尝试各自计时）；重试走手动环（SDK 无内置重试）
    const runOnce = async (): Promise<LLMResponse> => {
      const config = {
        ...baseConfig,
        ...(call.timeoutMs ? { abortSignal: AbortSignal.timeout(call.timeoutMs) } : {}),
      };
      if (call.stream) {
        const stream = await this.client.models.generateContentStream({ model, contents, config });
        return this.aggregateStream(stream);
      }
      const response = await this.client.models.generateContent({ model, contents, config });
      return this.fromResponse(response);
    };
    return withRetry(runOnce, call.maxRetries ?? 0);
  }

  private async aggregateStream(stream: AsyncGenerator<GenerateContentResponse>): Promise<LLMResponse> {
    let text = '';
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let usage: GenerateContentResponse['usageMetadata'];
    for await (const chunk of stream) {
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
        if (part.text && !part.thought) text += part.text;
        if (part.functionCall?.name) calls.push({ name: part.functionCall.name, args: (part.functionCall.args ?? {}) as Record<string, unknown> });
      }
    }
    const content: ContentBlock[] = [];
    if (text) content.push({ type: 'text', text });
    for (const c of calls) content.push({ type: 'tool_use', id: this.callId(), name: c.name, input: c.args });
    return {
      content,
      stopReason: calls.length ? 'tool_use' : 'end_turn',
      usage: { inputTokens: usage?.promptTokenCount ?? 0, outputTokens: usage?.candidatesTokenCount ?? 0 },
    };
  }

  private fromResponse(response: GenerateContentResponse): LLMResponse {
    const content: ContentBlock[] = [];
    for (const part of response.candidates?.[0]?.content?.parts ?? []) {
      if (part.text && !part.thought) content.push({ type: 'text', text: part.text });
      if (part.functionCall?.name) {
        content.push({ type: 'tool_use', id: this.callId(), name: part.functionCall.name, input: (part.functionCall.args ?? {}) as Record<string, unknown> });
      }
    }
    return {
      content,
      stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      usage: {
        inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }

  private callId(): string {
    return `call_${Math.random().toString(36).slice(2, 10)}`;
  }

  private async imagePart(img: LlmImage): Promise<Part | null> {
    if (img.data) return { inlineData: { mimeType: img.mimeType ?? 'image/jpeg', data: img.data } };
    if (img.url) {
      const fetched = await fetchImageAsBase64(img.url);
      return { inlineData: { mimeType: fetched.mimeType, data: fetched.data } };
    }
    return null;
  }

  private async toGeminiContent(msg: LLMMessage): Promise<Content> {
    const role = msg.role === 'assistant' ? 'model' : 'user';

    if (typeof msg.content === 'string') {
      return { role, parts: [{ text: msg.content }] };
    }

    const parts: Part[] = [];
    for (const block of msg.content) {
      if (block.type === 'text') {
        parts.push({ text: block.text });
      } else if (block.type === 'image') {
        const p = await this.imagePart(block.image);
        if (p) parts.push(p);
      } else if (block.type === 'tool_use') {
        parts.push({ functionCall: { name: block.name, args: block.input } });
      } else if (block.type === 'tool_result') {
        parts.push({ functionResponse: { name: 'tool', response: { result: block.content } } });
        // 附图跟在 functionResponse 之后的同一条用户消息里（gemini 工具结果不吃图）
        for (const img of block.images ?? []) {
          const p = await this.imagePart(img);
          if (p) parts.push(p);
        }
      }
      // passthrough 为其他协议私有块，忽略
    }
    return { role, parts };
  }

  private toFunctionDecl(tool: ToolDefinition): FunctionDeclaration {
    return {
      name: tool.name,
      description: tool.description,
      parameters: this.convertSchema(tool.input_schema) as Schema,
    };
  }

  /** JSON Schema → gemini Schema：object/array 递归 + enum + 标量（数组曾被错映射为 STRING，已修）。 */
  private convertSchema(schema: unknown): Record<string, unknown> {
    const s = (schema ?? {}) as Record<string, unknown>;
    const desc = typeof s.description === 'string' ? { description: s.description } : {};
    if (s.type === 'object') {
      const props = (s.properties ?? {}) as Record<string, unknown>;
      return {
        type: Type.OBJECT,
        ...desc,
        ...(Object.keys(props).length
          ? { properties: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, this.convertSchema(v)])) }
          : {}),
        ...(Array.isArray(s.required) ? { required: s.required } : {}),
      };
    }
    if (s.type === 'array') {
      return { type: Type.ARRAY, ...desc, ...(s.items ? { items: this.convertSchema(s.items) } : {}) };
    }
    const typeMap: Record<string, Type> = { string: Type.STRING, number: Type.NUMBER, boolean: Type.BOOLEAN, integer: Type.INTEGER };
    return {
      type: typeMap[String(s.type)] ?? Type.STRING,
      ...desc,
      ...(Array.isArray(s.enum) ? { enum: s.enum } : {}),
    };
  }
}
