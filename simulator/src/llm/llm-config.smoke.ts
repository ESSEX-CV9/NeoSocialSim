import { normalizeLlmConfig, mergeCallParams, type LlmCallParams } from '@socialsim/shared';
import type { LLMProvider, LLMResponse } from './types.js';
import { LlmRegistry } from './registry.js';
import { anthropicEffort, googleThinkingLevel, isRetryableError, toStrictSchema, withRetry, toDataUrl } from './provider-util.js';
import { GeminiProvider } from './provider-gemini.js';
import { OpenAICompatProvider } from './provider-openai.js';
import { OpenAIResponsesProvider } from './provider-openai-responses.js';

/**
 * L4b 配置系统冒烟（纯本地无网络）：v1→v2 规范化 / 参数合并与注入 / vision 环节两道闸 /
 * 思考映射 / strict schema 变换 / 重试判定与重试环 / gemini 工具 schema 嵌套（修数组错映射）/
 * openai 协议消息与图像转换。跑：npm run smoke:llm-config -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

async function run(): Promise<void> {
  // ---- v1 → v2 规范化（单点，shared）----
  const v1 = {
    providers: [
      { id: 'd', name: 'DS', source: 'deepseek', baseUrl: '', apiKey: 'kd', models: ['deepseek-chat', 'deepseek-reasoner'] },
      { id: 'g', name: 'G', source: 'google', baseUrl: '', apiKey: 'kg', models: ['gemini-2.5-flash'] },
      { id: 'o', name: 'GW', source: 'openai', baseUrl: 'https://gw.example/v1', apiKey: 'ko', models: [] },
    ],
    highModel: 'd|deepseek-chat',
    lowModel: 'd|deepseek-chat',
    roles: { status: 'low' },
  };
  const n = normalizeLlmConfig(v1);
  ok(n.providers[0]!.dialect === 'openai' && n.providers[1]!.dialect === 'google', 'v1 source → 协议（deepseek→openai / google 原样）');
  ok(n.providers[0]!.baseUrl === 'https://api.deepseek.com', 'v1 deepseek 空 baseUrl 落死官方地址（openai 协议空缺省已改指 OpenAI）');
  ok(n.providers[2]!.baseUrl === 'https://gw.example/v1', '已填 baseUrl 原样保留');
  ok(n.providers[0]!.models.length === 2 && n.providers[0]!.models[0]!.id === 'deepseek-chat', '裸字符串模型升格为对象');
  ok(n.roles?.status === 'low', 'roles 原样保留');

  // v2 直通：能力标记与参数不丢
  const v2 = normalizeLlmConfig({
    providers: [{ id: 'g', name: 'G', dialect: 'google', baseUrl: '', apiKey: 'k', defaults: { stream: true }, models: [{ id: 'm', vision: true, params: { temperature: 0.7 } }] }],
    highModel: 'g|m', lowModel: '', media: { captionEnabled: true },
  });
  const vResp = normalizeLlmConfig({ providers: [{ id: 'r', name: 'R', dialect: 'openai-responses', baseUrl: '', apiKey: 'k', models: [{ id: 'gpt-5-mini' }] }], highModel: 'r|gpt-5-mini', lowModel: '' });
  ok(vResp.providers[0]!.dialect === 'openai-responses', 'openai-responses 协议规范化直通不被归并');
  ok(v2.providers[0]!.models[0]!.vision === true && v2.providers[0]!.models[0]!.params?.temperature === 0.7, 'v2 直通：vision 标记与模型参数保留');
  ok(v2.providers[0]!.defaults?.stream === true && v2.media?.captionEnabled === true, 'v2 直通：供应商 defaults 与 media 开关保留');

  // ---- 参数合并：模型级盖过供应商级（逐字段）----
  const merged = mergeCallParams({ stream: true, temperature: 1.0, timeoutMs: 60000 }, { temperature: 0.3 });
  ok(merged.stream === true && merged.temperature === 0.3 && merged.timeoutMs === 60000, '参数合并：模型级覆盖供应商级、未覆盖字段继承');

  // ---- registry：参数注入包裹 + 解析回退 + vision 两道闸 ----
  let seenCall: LlmCallParams | undefined;
  const fake: LLMProvider = {
    chat: (p) => {
      seenCall = p.call;
      return Promise.resolve<LLMResponse>({ content: [{ type: 'text', text: 'x' }], stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 } });
    },
  };
  const reg = LlmRegistry.fromConfig(
    {
      providers: [
        {
          id: 'p', name: 'P', dialect: 'openai', baseUrl: 'https://x/v1', apiKey: 'k',
          defaults: { stream: true, maxRetries: 2 },
          models: [
            { id: 'big', params: { temperature: 0.5 } },
            { id: 'eyes', vision: true },
          ],
        },
      ],
      highModel: 'p|big',
      lowModel: 'p|eyes',
      roles: { vision: 'low' },
      media: { captionEnabled: true },
    },
    () => fake,
  );
  const rp = reg.resolve('rp')!;
  await rp.provider.chat({ system: 's', messages: [{ role: 'user', content: 'u' }] });
  ok(seenCall?.stream === true && seenCall?.maxRetries === 2 && seenCall?.temperature === 0.5, 'registry 包裹注入：供应商 defaults + 模型 params 合并进每次 chat');
  await rp.provider.chat({ system: 's', messages: [{ role: 'user', content: 'u' }], call: { temperature: 0.9 } });
  ok(seenCall?.temperature === 0.9 && seenCall?.stream === true, '调用方显式 call 字段盖过配置');
  ok(rp.vision !== true, 'rp 命中模型无 vision 标记');

  const vis = reg.resolve('vision');
  ok(vis !== null && vis.model === 'eyes' && vis.vision === true, 'vision 环节解析到带能看图标记的模型（captionEnabled 已开）');
  ok(reg.media().captionEnabled === true && reg.media().directVision === false, 'media 开关读数（未设=false）');

  // 闸一：captionEnabled 关 → vision 不可解析
  const regOff = LlmRegistry.fromConfig(
    { providers: [{ id: 'p', name: 'P', dialect: 'openai', baseUrl: 'https://x/v1', apiKey: 'k', models: [{ id: 'eyes', vision: true }] }], highModel: 'p|eyes', lowModel: '', roles: { vision: 'high' } },
    () => fake,
  );
  ok(regOff.resolve('vision') === null, 'captionEnabled 未开 → vision 环节不可用（作者显式开关）');
  ok(regOff.describe('vision').includes('关闭'), 'describe 说明 vision 因开关关闭');
  // 闸二：绑了没标能看图的模型 → 不可用
  const regBlind = LlmRegistry.fromConfig(
    { providers: [{ id: 'p', name: 'P', dialect: 'openai', baseUrl: 'https://x/v1', apiKey: 'k', models: [{ id: 'blind' }] }], highModel: 'p|blind', lowModel: '', roles: { vision: 'high' }, media: { captionEnabled: true } },
    () => fake,
  );
  ok(regBlind.resolve('vision') === null, '模型没标「能看图」→ vision 环节不可用');
  ok(regBlind.resolve('rp') !== null, '同模型其他环节照常可用');

  // ---- 世界策略覆盖（llm-policy）：档位 / 环节 / media 逐项盖过实例级，未设项跟随 ----
  const polCfg = {
    providers: [{ id: 'p', name: 'P', dialect: 'openai', baseUrl: 'https://x/v1', apiKey: 'k', models: [{ id: 'big' }, { id: 'eyes', vision: true }] }],
    highModel: 'p|big', lowModel: 'p|big', roles: { rp: 'high' }, media: { captionEnabled: true },
  };
  const regPol = LlmRegistry.fromConfig(polCfg, () => fake, {
    lowModel: 'p|eyes',
    roles: { rp: 'p|eyes', vision: 'p|eyes' },
    media: { captionEnabled: false },
  });
  ok(regPol.resolve('rp')?.model === 'eyes', '世界策略：环节直指盖过实例级 roles');
  ok(regPol.resolve('status')?.model === 'eyes', '世界策略：lowModel 覆盖（status 走默认 low 档）');
  ok(regPol.resolve('ca')?.model === 'big', '世界策略：未覆盖的环节跟随实例级（ca 走 high 档）');
  ok(regPol.media().captionEnabled === false && regPol.resolve('vision') === null, '世界策略：media 显式 false 也覆盖实例级 true');
  const regPolEmpty = LlmRegistry.fromConfig(polCfg, () => fake, {});
  ok(regPolEmpty.resolve('rp')?.model === 'big' && regPolEmpty.media().captionEnabled === true, '空策略：全跟随实例级');

  // vision 必须显式选定：未选不回落默认档（即便 low 档模型恰好能看图）
  const regNoVision = LlmRegistry.fromConfig(
    { providers: [{ id: 'p', name: 'P', dialect: 'openai', baseUrl: 'https://x/v1', apiKey: 'k', models: [{ id: 'eyes', vision: true }] }], highModel: 'p|eyes', lowModel: 'p|eyes', media: { captionEnabled: true } },
    () => fake,
  );
  ok(regNoVision.resolve('vision') === null, 'vision 未显式选定 → 不可用（不回落 low 档）');
  ok(regNoVision.describe('vision').includes('未选择'), 'describe 说明 vision 未选择看图模型');

  // ---- 思考映射 ----
  ok(anthropicEffort('none') === null && anthropicEffort('minimal') === 'low' && anthropicEffort('xhigh') === 'xhigh', 'anthropic 映射：none=关 / minimal 归 low / xhigh 直传');
  ok(googleThinkingLevel('none') === null && googleThinkingLevel('minimal') === 'MINIMAL' && googleThinkingLevel('xhigh') === 'HIGH', 'google 映射：none=预算0 / xhigh 封顶 HIGH');

  // ---- strict schema 变换 ----
  const strict = toStrictSchema({
    type: 'object',
    properties: {
      content: { type: 'string' },
      ns: { type: 'array', items: { type: 'object', properties: { n: { type: 'number' } } } },
    },
    required: ['content'],
  }) as { additionalProperties: boolean; required: string[]; properties: Record<string, { items?: { additionalProperties?: boolean; required?: string[] } }> };
  ok(strict.additionalProperties === false && strict.required.length === 2, 'strict：additionalProperties=false，required 补齐全部属性');
  ok(strict.properties.ns!.items?.additionalProperties === false && strict.properties.ns!.items?.required?.length === 1, 'strict：嵌套对象递归变换');

  // ---- 重试判定与重试环 ----
  ok(isRetryableError({ status: 429 }) && isRetryableError({ status: 503 }) && !isRetryableError({ status: 400 }), '可重试判定：429/5xx 是、参数类 4xx 否');
  ok(isRetryableError({ code: 'ECONNRESET' }) && isRetryableError({ name: 'AbortError' }), '网络中断与超时中断可重试');
  let attempts = 0;
  const value = await withRetry(() => {
    attempts++;
    if (attempts < 3) return Promise.reject({ status: 500 });
    return Promise.resolve('done');
  }, 3);
  ok(value === 'done' && attempts === 3, `重试环：5xx 重试后成功（尝试 ${attempts} 次）`);
  attempts = 0;
  const hard = await withRetry(() => { attempts++; return Promise.reject({ status: 400 }); }, 3).catch((e: { status: number }) => e.status);
  ok(hard === 400 && attempts === 1, '重试环：不可重试错误立抛不重试');

  // ---- gemini 工具 schema 嵌套（修「数组被错映射为 STRING」缺陷）----
  const gem = new GeminiProvider('k');
  const decl = (gem as unknown as { toFunctionDecl: (t: { name: string; description: string; input_schema: Record<string, unknown> }) => { parameters: Record<string, unknown> } })
    .toFunctionDecl({
      name: 'attach_media',
      description: 'x',
      input_schema: {
        type: 'object',
        properties: {
          ns: { type: 'array', items: { type: 'number' }, description: '候选编号' },
          mode: { type: 'string', enum: ['a', 'b'] },
          nested: { type: 'object', properties: { deep: { type: 'boolean' } } },
        },
        required: ['ns'],
      },
    });
  const gp = decl.parameters as { properties: Record<string, { type: string; items?: { type: string }; enum?: string[]; properties?: Record<string, { type: string }> }>; required: string[] };
  ok(gp.properties.ns!.type === 'ARRAY' && gp.properties.ns!.items?.type === 'NUMBER', 'gemini schema：数组→ARRAY(items NUMBER)（原缺陷会错映射为 STRING）');
  ok(gp.properties.mode!.enum?.length === 2 && gp.properties.nested!.properties?.deep?.type === 'BOOLEAN', 'gemini schema：enum 与嵌套对象保留');
  ok(gp.required.length === 1, 'gemini schema：required 保留');

  // ---- openai 协议消息转换（图像与工具结果附图）----
  const oa = new OpenAICompatProvider('k', 'https://x/v1');
  const toMsgs = (m: Parameters<LLMProvider['chat']>[0]['messages'][number]) =>
    (oa as unknown as { toOpenAIMessages: (m: unknown) => Array<Record<string, unknown>> }).toOpenAIMessages(m);
  const userImg = toMsgs({ role: 'user', content: [{ type: 'text', text: '看这个' }, { type: 'image', image: { mimeType: 'image/png', data: 'AAAA' } }] });
  const parts = userImg[0]!.content as Array<{ type: string; image_url?: { url: string } }>;
  ok(parts.length === 2 && parts[1]!.type === 'image_url' && parts[1]!.image_url!.url.startsWith('data:image/png;base64,'), 'openai：用户图像块 → image_url(data URL)');
  const trMsgs = toMsgs({
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'ok', images: [{ url: 'http://x/1.jpg' }] },
      { type: 'tool_result', tool_use_id: 't2', content: 'ok2' },
    ],
  });
  ok(trMsgs.length === 3 && trMsgs[0]!.role === 'tool' && trMsgs[1]!.role === 'tool' && trMsgs[2]!.role === 'user', 'openai：多 tool_result 各成 tool 消息，附图转紧随其后的用户消息');
  ok(toDataUrl({ url: 'http://x/1.jpg' }) === 'http://x/1.jpg' && toDataUrl({}) === null, 'toDataUrl：URL 直传、空载荷为 null');

  // ---- openai-responses 协议消息转换（input 条目 / 图像 / 工具结果 / reasoning 条目回传）----
  const orp = new OpenAIResponsesProvider('k', 'https://x/v1');
  const toItems = (m: Parameters<LLMProvider['chat']>[0]['messages'][number]) =>
    (orp as unknown as { toInputItems: (m: unknown) => Array<Record<string, unknown>> }).toInputItems(m);
  const rUserImg = toItems({ role: 'user', content: [{ type: 'text', text: '看这个' }, { type: 'image', image: { mimeType: 'image/png', data: 'AAAA' } }] });
  const rParts = rUserImg[0]!.content as Array<{ type: string; image_url?: string }>;
  ok(rParts.length === 2 && rParts[0]!.type === 'input_text' && rParts[1]!.type === 'input_image' && rParts[1]!.image_url!.startsWith('data:image/png;base64,'), 'responses：用户图像块 → input_image(data URL)');
  const rTr = toItems({
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'call_1', content: 'ok', images: [{ url: 'http://x/1.jpg' }] },
      { type: 'tool_result', tool_use_id: 'call_2', content: 'ok2' },
    ],
  });
  ok(
    rTr.length === 3 && rTr[0]!.type === 'function_call_output' && rTr[0]!.call_id === 'call_1' && rTr[1]!.type === 'function_call_output' && rTr[2]!.role === 'user',
    'responses：tool_result → function_call_output，附图转紧随其后的用户消息',
  );
  const rAsst = toItems({
    role: 'assistant',
    content: [
      { type: 'passthrough', raw: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'zzz' } },
      { type: 'tool_use', id: 'call_9', name: 'search_media', input: { q: '薙刀' } },
      { type: 'text', text: '我找找' },
    ],
  });
  ok(
    rAsst.length === 3 && rAsst[0]!.type === 'reasoning' && rAsst[1]!.type === 'function_call' && rAsst[1]!.call_id === 'call_9' && rAsst[2]!.role === 'assistant',
    'responses：reasoning 条目原样回传且保持在 function_call 之前，文本成 assistant 消息',
  );
  // 输出条目 → 内容块（reasoning→passthrough、function_call→tool_use、message→text）
  const fromResp = (orp as unknown as { fromResponse: (r: unknown) => LLMResponse }).fromResponse({
    output: [
      { type: 'reasoning', id: 'rs_2', summary: [], encrypted_content: 'yyy' },
      { type: 'function_call', id: 'fc_1', call_id: 'call_7', name: 'attach_media', arguments: '{"ns":[3]}' },
      { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '选好了', annotations: [] }] },
    ],
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  ok(
    fromResp.content.length === 3 && fromResp.content[0]!.type === 'passthrough' && fromResp.content[1]!.type === 'tool_use' &&
      (fromResp.content[1] as { id: string }).id === 'call_7' && fromResp.content[2]!.type === 'text' && fromResp.stopReason === 'tool_use',
    'responses：输出条目→内容块（reasoning 存为 passthrough、function_call→tool_use、含工具即 tool_use 停止）',
  );
  ok(fromResp.usage.inputTokens === 10 && fromResp.usage.outputTokens === 5, 'responses：usage 取 input/output_tokens');
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
