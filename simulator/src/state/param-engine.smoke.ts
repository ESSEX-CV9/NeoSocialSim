import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { evalExpr } from '../tuning/expr.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { tickParams } from './param-engine.js';

/**
 * 参数引擎模块冒烟（纯本地，不连社交站）：验证
 *  - 受限算式语言（四则/取最值/条件/clamp/除零容错/语法错回退）
 *  - 参数注册表加载（情绪五维种子 + 世界级自定义累积/派生参数 deep-merge）
 *  - 参数引擎 tickParams：内置线性自衰减、作者公式累积、派生重算、范围夹取
 * 跑：npm run smoke:params -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
function close(a: number, b: number, tol = 0.01): boolean { return Math.abs(a - b) <= tol; }

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'param-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

try {
  // ---- 1) 受限算式语言 ----
  ok(evalExpr('2 * 3 + 1', {}) === 7, 'expr: 乘加优先级 (=7)');
  ok(evalExpr('max(min(10, x), 2)', { x: 5 }) === 5, 'expr: min/max 嵌套 (x=5→5)');
  ok(evalExpr('a > b ? 100 : 0', { a: 3, b: 1 }) === 100, 'expr: 条件三元 (真→100)');
  ok(evalExpr('clamp(x, 0, 10)', { x: 50 }) === 10, 'expr: clamp (50→10)');
  ok(evalExpr('-(2 + 3) * 2', {}) === -10, 'expr: 一元负 + 括号 (=-10)');
  ok(evalExpr('y / 0', { y: 5 }) === 0, 'expr: 除零容错 (=0)');
  ok(evalExpr('这是 $$ 语法错', {}) === 0, 'expr: 语法错回退 fallback (=0)');
  ok(evalExpr('恰饭压力 * 0.5', { 恰饭压力: 40 }) === 20, 'expr: 中文标识符取 ctx (=20)');

  // ---- 2) 注册表：全局五维 + 世界级自定义参数 deep-merge ----
  writeFileSync(path.join(worldDir, 'params.json'), JSON.stringify({
    params: {
      恰饭压力: { range: [0, 100], kind: 'cumulative', baseline: 20, decay: { mode: 'none' }, formula: '0.5', llmAdjustable: true },
      状态稳定度: { range: [0, 100], kind: 'derived', formula: '100 - volatility' },
    },
  }), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const reg = tuning.params();
  ok(['energy', 'valence', 'volatility', 'boredom', 'confidence'].every((n) => reg.has(n)), '注册表载入情绪五维种子');
  ok(reg.has('恰饭压力') && reg.has('状态稳定度'), '世界级自定义参数 deep-merge 载入');
  ok(reg.list().length === 7, `参数总数 = 5 种子 + 2 自定义 (${reg.list().length})`);
  ok(reg.derived().length === 1 && reg.derived()[0]!.name === '状态稳定度', '派生型识别正确');

  // ---- 3) 引擎：init / 自衰减 / 公式累积 / 派生重算 / 夹取 ----
  const profile: NpcProfile = {
    userId: 9101, handle: 'param_test', drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: -40, morality: -20 }, interests: ['手游'], factions: ['二游'],
    chronotype: 'balanced', postingArchetype: 'regular',
  };
  const eReg = new EntityRegistry();
  const e = eReg.register({ userId: '9101', displayName: '测试', profile }, tuning);

  ok(close(e.mood['恰饭压力']!, 20), `自定义累积参数初始化=基线 (${e.mood['恰饭压力']})`);
  ok(close(e.mood['状态稳定度']!, 100 - e.mood.volatility!), `派生参数初始化=公式 100-volatility (${e.mood['状态稳定度']?.toFixed(2)})`);

  // valence 拉到 90，跑 10 模拟分钟：线性衰减率 0.12/min → 90 - 1.2 = 88.8（与旧 decayMood 一致）。
  e.mood.valence = 90;
  tickParams(e, 10, tuning);
  ok(close(e.mood.valence!, 88.8), `valence 线性自衰减 90→88.8 (${e.mood.valence?.toFixed(2)})`);
  ok(close(e.mood['恰饭压力']!, 25), `自定义参数按公式累积 +0.5×10 → 25 (${e.mood['恰饭压力']?.toFixed(2)})`);
  ok(close(e.mood['状态稳定度']!, 100 - e.mood.volatility!), '派生参数 tick 后随当前值重算');

  // 范围夹取：把累积参数顶到范围外，tick 后夹回上界。
  e.mood['恰饭压力'] = 250;
  tickParams(e, 0.001, tuning);
  ok(e.mood['恰饭压力']! <= 100, `范围夹取生效 (${e.mood['恰饭压力']})`);
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
