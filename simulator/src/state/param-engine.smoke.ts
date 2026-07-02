import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { evalExpr, extractRefs } from '../tuning/expr.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { tickParams, signalCtx } from './param-engine.js';

/**
 * 参数引擎模块冒烟（纯本地，不连社交站）：验证
 *  - 受限算式语言（四则/取最值/条件/clamp/除零容错/语法错回退/{引用} token）
 *  - 参数注册表加载（情绪五维种子 + 世界级自定义累积/派生参数 deep-merge + displayName + {显示名}规范化）
 *  - 参数引擎 tickParams：内置线性自衰减、作者公式累积（含计数信号）、派生重算、范围夹取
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
  ok(evalExpr('{恰饭压力} * 0.5 + {energy}', { 恰饭压力: 40, energy: 10 }) === 30, 'expr: {引用} token 求值 (=30)');
  ok(evalExpr('8 + (100 - { 精力 }) * 0.05', { 精力: 60 }) === 10, 'expr: {引用} 内空白容忍 (=10)');
  ok(evalExpr('{未闭合', {}) === 0, 'expr: { 未闭合回退 fallback (=0)');
  const refs = extractRefs('8 + (100 - {精力}) * 0.05 + max(0, 裸名)');
  ok(refs.braced.length === 1 && refs.braced[0] === '精力' && refs.bare.length === 1 && refs.bare[0] === '裸名', 'extractRefs: 花括号引用与裸标识符分开抽取');

  // ---- 2) 注册表：全局五维 + 世界级自定义参数 deep-merge ----
  writeFileSync(path.join(worldDir, 'params.json'), JSON.stringify({
    params: {
      恰饭压力: { range: [0, 100], kind: 'cumulative', baseline: 20, decay: { mode: 'none' }, formula: '0.5', llmAdjustable: true },
      状态稳定度: { range: [0, 100], kind: 'derived', formula: '100 - {易燃度}' },
    },
  }), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const reg = tuning.params();
  ok(['energy', 'valence', 'volatility', 'boredom', 'confidence'].every((n) => reg.has(n)), '注册表载入情绪五维种子');
  ok(reg.get('valence')?.displayName === '心情' && reg.get('energy')?.displayName === '精力', '内置参数带中文显示名');
  ok(reg.get('恰饭压力')?.displayName === '恰饭压力', '自定义参数显示名缺省=稳定键');
  ok(reg.has('恰饭压力') && reg.has('状态稳定度'), '世界级自定义参数 deep-merge 载入');
  ok(reg.list().length === 7, `参数总数 = 5 种子 + 2 自定义 (${reg.list().length})`);
  ok(reg.derived().length === 1 && reg.derived()[0]!.name === '状态稳定度', '派生型识别正确');
  ok(reg.get('状态稳定度')?.formula === '100 - {volatility}', `{显示名} 加载时规范化为 {稳定键} (${reg.get('状态稳定度')?.formula})`);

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
  const T0 = 1_700_000_000_000;
  e.mood.valence = 90;
  tickParams(e, 10, tuning, T0);
  ok(close(e.mood.valence!, 88.8), `valence 线性自衰减 90→88.8 (${e.mood.valence?.toFixed(2)})`);
  ok(close(e.mood['恰饭压力']!, 25), `自定义参数按公式累积 +0.5×10 → 25 (${e.mood['恰饭压力']?.toFixed(2)})`);
  ok(close(e.mood['状态稳定度']!, 100 - e.mood.volatility!), '派生参数 tick 后随当前值重算（{易燃度} 引用）');

  // 范围夹取：把累积参数顶到范围外，tick 后夹回上界。
  e.mood['恰饭压力'] = 250;
  tickParams(e, 0.001, tuning, T0);
  ok(e.mood['恰饭压力']! <= 100, `范围夹取生效 (${e.mood['恰饭压力']})`);

  // ---- 4) 计数信号：记忆里的读数进公式上下文 ----
  e.memory.push({ type: 'reply_received', from: 'u2', postId: 'p1', sentiment: 'hostile', at: T0 });
  e.memory.push({ type: 'reply_received', from: 'u3', postId: 'p1', sentiment: 'friendly', at: T0 });
  e.memory.push({ type: 'liked_received', from: 'u4', postId: 'p1', at: T0 });
  e.flags.lastPostAt = T0 - 30 * 60_000; // 30 模拟分钟前发过帖
  const sig = signalCtx(e, T0, tuning);
  ok(sig.recentReplies === 2 && sig.ownPostLikes === 1, `信号计数：被回复 ${sig.recentReplies} / 被赞 ${sig.ownPostLikes}`);
  ok(close(sig.minsSinceLastPost!, 30), `距上帖分钟 (${sig.minsSinceLastPost})`);
  const fresh = eReg.register({ userId: '9102', displayName: '测试2', profile: { ...profile, userId: 9102, handle: 'param_test2' } }, tuning);
  ok(signalCtx(fresh, T0, tuning).minsSinceLastPost === 10080, '从未发帖 → 距上帖分钟取封顶值（tuning signals.minsSinceLastPostCap）');
  // 公式能读信号：黑红值每分钟 +被回复次数*0.1
  writeFileSync(path.join(worldDir, 'params.json'), JSON.stringify({
    params: { 黑红值: { range: [0, 100], kind: 'cumulative', baseline: 0, decay: { mode: 'none' }, formula: '{最近被回复次数} * 0.1', llmAdjustable: false } },
  }), 'utf-8');
  const tuning2 = new TuningService(dataDir);
  tuning2.load(WORLD);
  const e2 = new EntityRegistry().register({ userId: '9101', displayName: '测试', profile }, tuning2);
  e2.memory.push({ type: 'reply_received', from: 'u2', postId: 'p1', sentiment: 'hostile', at: T0 });
  e2.memory.push({ type: 'reply_received', from: 'u3', postId: 'p1', sentiment: 'hostile', at: T0 });
  tickParams(e2, 10, tuning2, T0);
  ok(close(e2.mood['黑红值']!, 2), `公式引用计数信号：被回复2次 ×0.1×10min → 黑红值=2 (${e2.mood['黑红值']?.toFixed(2)})`);
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
