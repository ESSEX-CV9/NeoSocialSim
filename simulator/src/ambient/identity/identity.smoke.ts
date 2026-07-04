import { HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';
import { loadConfig } from '../../config.js';
import { loadIdentity } from './word-banks.js';
import { generateIdentity } from './assembler.js';

/**
 * 氛围号身份生成器冒烟（纯本地、用仓库 global-config/identity 真数据）：
 *  A 造几百个身份——handle 全合法 / 不踩建号守卫 / 批内不撞 / displayName 非空 / style 合法；
 *  B 风格分布——三风格都能抽到，且大头是权重高的两种；
 *  C 确定性——同种子同批可复现；
 *  D 空语法保护——语法为空返回 null。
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
const { grammar, banks } = loadIdentity(cfg.dataDir, '__none__'); // 无该世界 → 纯全局数据

console.log('A/B/C. 批量生成');
const N = 400;
function batch(seed: number): Array<{ handle: string; displayName: string; style: string }> {
  const rng = mulberry32(seed);
  const taken = new Set<string>();
  const out = [];
  for (let i = 0; i < N; i++) {
    const id = generateIdentity(grammar, banks, rng, taken);
    if (id) out.push(id);
  }
  return out;
}

const b1 = batch(1234);
ok(b1.length >= N * 0.95, `A1 生成率高（${b1.length}/${N}）`);
ok(b1.every((x) => HANDLE_REGEX.test(x.handle)), 'A2 handle 全合法 ASCII 2–20 位');
ok(b1.every((x) => !looksLikeBotHandle(x.handle)), 'A3 无一踩建号命名守卫');
ok(new Set(b1.map((x) => x.handle.toLowerCase())).size === b1.length, 'A4 批内 handle 不撞');
ok(b1.every((x) => x.displayName.trim().length > 0), 'A5 displayName 非空');
ok(b1.every((x) => x.style in grammar.styles), 'A6 style 合法');

const styleCount = new Map<string, number>();
for (const x of b1) styleCount.set(x.style, (styleCount.get(x.style) ?? 0) + 1);
ok(styleCount.size === 3, `B1 三种风格都出现（${[...styleCount.keys()].join('/')}）`);
ok((styleCount.get('中文本名') ?? 0) > (styleCount.get('中英混') ?? 0), 'B2 高权重风格占比更大（本名 > 中英混）');

const b2 = batch(1234);
ok(JSON.stringify(b1) === JSON.stringify(b2), 'C1 同种子同批可复现');

console.log('D. 空语法保护');
ok(generateIdentity({ handle: [], styles: {} }, {}, mulberry32(1), new Set()) === null, 'D1 空语法返回 null');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
