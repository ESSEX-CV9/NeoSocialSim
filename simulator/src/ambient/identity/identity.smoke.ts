import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import { loadConfig } from '../../config.js';
import { loadIdentity } from './word-banks.js';
import { generateIdentity } from './assembler.js';
import type { GeneratedIdentity } from './types.js';

/**
 * 氛围号身份生成器冒烟（纯本地、用仓库 global-config/identity 真数据）：
 *  A 逐语言造一批——@ID 合法 / 不踩守卫 / 批内不撞 / 昵称非空 / 语言回填正确 / 风格合法；
 *  B 名字机制——@ID 含名字英文拼法；对得上的号昵称含名字显示形；对不上的号也存在；对得上比例≈配置；
 *  C 确定性——同语言同种子可复现；
 *  D 保护——空语法返回 null；未知语言回落默认语言。
 * 跑：npm run smoke:identity -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cfg = loadConfig();
const { grammar, banks, seedBanks } = loadIdentity(cfg.dataDir, '__none__'); // 无该世界 → 纯全局数据

const N = 200;
function batch(language: string, seed: number): GeneratedIdentity[] {
  const rng = mulberry32(seed);
  const taken = new Set<string>();
  const out: GeneratedIdentity[] = [];
  for (let i = 0; i < N; i++) {
    const id = generateIdentity(grammar, seedBanks, banks, language, rng, taken);
    if (id) out.push(id);
  }
  return out;
}

const LANGS = ['zh', 'en', 'ja', 'ko'];
for (const L of LANGS) {
  console.log(`\n${L}. 批量生成`);
  const lang = grammar.languages[L]!;
  const b = batch(L, 1234);
  ok(b.length >= N * 0.9, `A1 生成率高（${b.length}/${N}）`);
  ok(b.every((x) => HANDLE_REGEX.test(x.handle)), 'A2 @ID 全合法 ASCII 2–20 位');
  ok(b.every((x) => !looksLikeBotHandle(x.handle)), 'A3 无一踩建号守卫');
  ok(new Set(b.map((x) => x.handle.toLowerCase())).size === b.length, 'A4 批内 @ID 不撞');
  ok(b.every((x) => x.displayName.trim().length > 0), 'A5 昵称非空');
  ok(b.every((x) => x.language === L), 'A6 语言回填正确');
  ok(b.every((x) => x.style in lang.styles), 'A7 风格合法');

  ok(b.every((x) => x.handle.toLowerCase().includes(x.seed.a.toLowerCase())), 'B1 @ID 含名字的英文拼法');
  const matched = b.filter((x) => x.matched);
  ok(matched.length > 0, 'B2 有对得上的号');
  ok(matched.every((x) => x.displayName.includes(x.seed.d)), 'B3 对得上的号昵称露了名字（含显示形）');
  ok(b.some((x) => !x.matched), 'B4 有对不上的号');
  const rate = matched.length / b.length;
  const cfgRate = lang.matchRate ?? grammar.matchRate;
  ok(Math.abs(rate - cfgRate) <= 0.15, `B5 对得上比例≈${cfgRate}（实测 ${rate.toFixed(2)}）`);
}

console.log('\nC. 确定性');
ok(JSON.stringify(batch('zh', 777)) === JSON.stringify(batch('zh', 777)), 'C1 同语言同种子可复现');

console.log('\nD. 保护');
ok(
  generateIdentity({ matchRate: 0.35, defaultLanguage: 'zh', languages: {} }, {}, {}, 'zh', mulberry32(1), new Set()) === null,
  'D1 空语法返回 null',
);
const unk = batch('xx', 42); // 未知语言 → 回落 defaultLanguage(zh)
ok(unk.length > 0 && unk.every((x) => x.language === 'zh'), 'D2 未知语言回落默认语言');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
