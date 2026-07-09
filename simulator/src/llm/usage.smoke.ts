import path from 'node:path';
import { rmSync } from 'node:fs';
import {
  DEFAULT_USD_TO_CNY,
  effectivePricing,
  estimateCostCny,
  lookupPriceTable,
  normalizeLlmConfig,
  type LlmPriceTable,
} from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { LlmRegistry } from './registry.js';
import { UsageStore, localDay } from './usage-store.js';
import type { LLMProvider } from './types.js';

/**
 * LLM 用量账本 + 资费估算 + 预算闸冒烟（设计 m5-llm-usage-budget.md §2-§4；自带 fixture 现写现清）：
 *  A 规范化透传——pricing/budget/usdToCny 过 normalizeLlmConfig 不丢（已知陷阱的守门断言）；
 *  B 资费估算——作者价 > 内置表（精确/前缀）> 未定价 null；美元折算；
 *  C 记账钩子——包裹层每次成功调用回报一行（按环节归因、vision 直调同样被收）；
 *  D 预算闸——每日上限超限该家停用、回退接住（贵的爆了便宜的顶）、缓存置脏即时生效；
 *  E 总额上限——sinceMs 起算、跨注册表重建账本常驻、隔日旧账不进每日口径；
 * 跑：npm run smoke:usage -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const scratch = path.join(loadConfig().dataDir, '.usage-smoke');
rmSync(scratch, { recursive: true, force: true });
const store = new UsageStore(scratch);

/** 替身 provider：每次 chat 固定用量 3000 入 + 2000 出。 */
const stubFactory = ((): LLMProvider => ({
  chat: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'ok' }], stopReason: 'end_turn', usage: { inputTokens: 3000, outputTokens: 2000 } }),
})) as unknown as typeof import('./provider-factory.js').createProvider;

const TABLE: LlmPriceTable = {
  asOf: '2026-01',
  entries: [
    { match: 'small-model', inputPerM: 10, outputPerM: 10, currency: 'CNY' },
    { match: 'usd-model', inputPerM: 1, outputPerM: 2, currency: 'USD' },
    { match: 'usd', inputPerM: 99, outputPerM: 99, currency: 'USD' }, // 更短前缀，不该赢过上面
  ],
};

async function run(): Promise<void> {
  console.log('A. 规范化透传（已知陷阱守门）');
  const norm = normalizeLlmConfig({
    providers: [{
      id: 'p', name: 'P', dialect: 'openai', baseUrl: '', apiKey: 'k',
      budget: { dailyCost: 5, totalCost: 100, sinceMs: 123 },
      models: [{ id: 'm', pricing: { inputPerM: 2, outputPerM: 8, currency: 'USD' } }],
    }],
    highModel: 'p|m', lowModel: '', usdToCny: 7.5,
  });
  ok(norm.providers[0]!.budget?.dailyCost === 5 && norm.providers[0]!.budget?.sinceMs === 123, 'A1 供应商 budget 透传');
  ok(norm.providers[0]!.models[0]!.pricing?.outputPerM === 8 && norm.providers[0]!.models[0]!.pricing?.currency === 'USD', 'A2 模型 pricing 透传');
  ok(norm.usdToCny === 7.5, 'A3 usdToCny 透传');

  console.log('B. 资费估算');
  ok(lookupPriceTable(TABLE, 'usd-model-20260101')?.match === 'usd-model', 'B1 前缀匹配取最长');
  ok(lookupPriceTable(TABLE, 'unknown') === null, 'B2 无命中 null');
  const authorPriced = effectivePricing({ id: 'small-model', pricing: { inputPerM: 100, outputPerM: 100 } }, 'small-model', TABLE);
  ok(authorPriced?.inputPerM === 100, 'B3 作者价优先于内置表');
  const tablePriced = effectivePricing({ id: 'small-model' }, 'small-model', TABLE);
  ok(tablePriced?.inputPerM === 10, 'B4 没填作者价用内置表');
  ok(effectivePricing(undefined, 'unknown', TABLE) === null, 'B5 都没有=未定价 null');
  const usd = estimateCostCny({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, { inputPerM: 1, outputPerM: 2, currency: 'USD' }, 7);
  ok(usd === 21, `B6 美元折算（1+2 美元 × 7 = ${usd}）`);
  ok(estimateCostCny({ inputTokens: 999, outputTokens: 999 }, null) === null, 'B7 未定价的钱是 null 不是 0');

  console.log('C. 记账钩子');
  // 贵家（有预算）+ 便宜家（无预算）；rp=high 在贵家、status=low 在便宜家。
  const cfg = {
    providers: [
      {
        id: 'pricey', name: '贵', dialect: 'openai', baseUrl: '', apiKey: 'k1',
        budget: { dailyCost: 1 }, // 每日 ¥1；big-model 每次 5000 token × ¥100/M = ¥0.5
        models: [{ id: 'big-model', pricing: { inputPerM: 100, outputPerM: 100, currency: 'CNY' } }],
      },
      {
        id: 'cheap', name: '便宜', dialect: 'openai', baseUrl: '', apiKey: 'k2',
        models: [{ id: 'small-model', vision: true, pricing: { inputPerM: 1, outputPerM: 1, currency: 'CNY' } }],
      },
    ],
    highModel: 'pricey|big-model', lowModel: 'cheap|small-model',
    roles: { rp: 'high', status: 'low', vision: 'cheap|small-model' },
    media: { captionEnabled: true },
  };
  const hooks = {
    usage: store,
    priceTable: TABLE,
    onUsage: (e: { providerId: string; model: string; role: string; inputTokens: number; outputTokens: number }) =>
      store.record({ ...e, at: Date.now(), worldId: 'smoke-world' }),
  };
  const reg = LlmRegistry.fromConfig(cfg, stubFactory, undefined, hooks);

  const rp1 = reg.resolve('rp');
  ok(rp1?.model === 'big-model', 'C1 rp 解析到 high（贵家未超限）');
  await rp1!.provider.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }] });
  const today = localDay(Date.now());
  const priceyToday = store.tokensByModelOnDay('pricey', today);
  ok(priceyToday.length === 1 && priceyToday[0]!.inputTokens === 3000 && priceyToday[0]!.outputTokens === 2000, 'C2 调用落账（模型/token 对得上）');
  const v = reg.resolve('vision');
  ok(v?.model === 'small-model', 'C3 vision 解析（能看图+开关）');
  await v!.provider.chat({ system: 's', messages: [{ role: 'user', content: 'img' }] });
  ok(store.tokensByModelOnDay('cheap', today).length === 1, 'C4 vision 直调同样被记账');

  console.log('D. 预算闸（每日）');
  ok(reg.resolve('rp')?.model === 'big-model', 'D1 花 ¥0.5/¥1 未超限，rp 仍在贵家');
  await reg.resolve('rp')!.provider.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }] }); // 第二笔 → ¥1.0 达线
  const rpAfter = reg.resolve('rp');
  ok(rpAfter?.model === 'small-model', `D2 贵家达线即停用，rp 回退到便宜家（${rpAfter?.model}）`);
  ok(reg.resolve('status')?.model === 'small-model', 'D3 low 档环节不受贵家影响');
  ok(reg.anyResolvable(), 'D4 世界仍有可用模型（没有全停）');

  console.log('E. 总额上限与账本常驻');
  // 新注册表（模拟热重载/重启）+ 同一账本：给便宜家设总额 ¥0.01（已有 vision 一笔 5000 token × ¥1/M = ¥0.005…再一笔就超）。
  const cfg2 = structuredClone(cfg) as typeof cfg & { providers: Array<Record<string, unknown>> };
  (cfg2.providers[1] as Record<string, unknown>).budget = { totalCost: 0.008, sinceMs: 0 };
  const reg2 = LlmRegistry.fromConfig(cfg2, stubFactory, undefined, hooks);
  ok(reg2.resolve('status')?.model === 'small-model', 'E1 便宜家累计 ¥0.005 < 0.008 仍可用（账本跨注册表常驻）');
  await reg2.resolve('status')!.provider.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }] }); // 累计 ¥0.010 ≥ 0.008 达线
  ok(reg2.resolve('status') === null, 'E2 便宜家总额超限、贵家每日也超（账本常驻）→ 环节不可用，降级链接管');
  ok(!reg2.anyResolvable(), 'E3 全部供应商超限 = 全局无可用模型');
  // 隔日旧账不进每日口径：直接塞一笔两天前的大额，不影响今天的每日判断。
  store.record({ at: Date.now() - 2 * 86_400_000, worldId: null, providerId: 'pricey', model: 'big-model', role: 'rp', inputTokens: 9_000_000, outputTokens: 9_000_000 });
  const sinceAll = store.tokensByModelSince('pricey', 0);
  ok(sinceAll[0]!.inputTokens === 9_006_000, 'E4 总额口径含旧账（9000000+6000）');
  ok(store.tokensByModelOnDay('pricey', today)[0]!.inputTokens === 6000, 'E5 每日口径不含隔日旧账');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  rmSync(scratch, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
