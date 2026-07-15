import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { pickEnumBand, type NpcProfile, type StatusEvent } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { evalExpr, extractRefs } from '../tuning/expr.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { tickParams, signalCtx } from './param-engine.js';
import { applyParamOps, upBridgeOptions } from '../prompt/up-bridge.js';
import { buildStatusUserMessage } from '../agents/status.js';
import { recordNpcEvent, maybeFlushStatusEvents, type StatusWritebackQueue, type WritebackTask } from '../systems/status-writeback-queue.js';

/**
 * 参数引擎模块冒烟（纯本地，不连社交站）：验证
 *  - 受限算式语言（四则/取最值/条件/clamp/除零容错/语法错回退/{引用} token）
 *  - 变量视图加载（情绪五维出厂卡 + 世界卡并存 + displayName + 公式 {显示名}→{key} 规范化）
 *  - 参数引擎 tickParams：内置线性自衰减、作者公式累积（含计数信号）、派生重算、范围夹取
 *  - 枚举卡（docs/m5-enum-params.md）：解析/缺省补齐/set 应用与拒绝/Status 参数行/枚举 band 命中/半 LLM 回写链
 *  - 视图合成（docs/m5-variable-cards.md §四）：世界 appliesTo 名单过滤 / 角色重写（枚举按值合并·数值整组替换）/ 私有卡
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

  // ---- 2) 变量视图：全局出厂五维 + 世界卡并存 + 公式别名规范化（{显示名}→{key}）----
  const HANDLE = 'param_test';
  const varsDir = path.join(worldDir, 'variables');
  mkdirSync(varsDir, { recursive: true });
  // 一卡一文件（文件名即 key）：世界自建累积卡「恰饭压力」+ 派生卡「状态稳定度」（公式引用出厂卡显示名「易燃度」）。
  writeFileSync(path.join(varsDir, '恰饭压力.json'), JSON.stringify({ kind: 'cumulative', range: [0, 100], baseline: 20, decay: { mode: 'none' }, formula: '0.5', llmAdjustable: true }), 'utf-8');
  writeFileSync(path.join(varsDir, '状态稳定度.json'), JSON.stringify({ kind: 'derived', formula: '100 - {易燃度}' }), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const view = tuning.viewFor(HANDLE);
  ok(['energy', 'valence', 'volatility', 'boredom', 'confidence'].every((n) => view.has(n)), '变量视图载入情绪五维出厂卡');
  ok(view.get('valence')?.displayName === '心情' && view.get('energy')?.displayName === '精力', '出厂卡带中文显示名');
  ok(view.get('恰饭压力')?.displayName === '恰饭压力', '世界卡显示名缺省=稳定键');
  ok(view.has('恰饭压力') && view.has('状态稳定度'), '世界卡与出厂卡并存载入视图');
  ok(view.cumulative().length === 6, `运行时累积卡 = 5 出厂 + 1 世界 (${view.cumulative().length})`);
  ok(view.derived().length === 1 && view.derived()[0]!.key === '状态稳定度', '运行时派生卡识别正确（relation/profile 派生不计）');
  ok(view.get('状态稳定度')?.formula === '100 - {volatility}', `{显示名} 加载时规范化为 {稳定键} (${view.get('状态稳定度')?.formula})`);

  // ---- 3) 引擎：init / 自衰减 / 公式累积 / 派生重算 / 夹取 ----
  const profile: NpcProfile = {
    userId: 9101, handle: HANDLE, drivingMode: 'pure_sim', degradePolicy: 'degrade',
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
  // 公式能读信号：黑红值每分钟 +被回复次数*0.1（世界卡，公式引用信号显示名「最近被回复次数」）。
  writeFileSync(path.join(varsDir, '黑红值.json'), JSON.stringify({ kind: 'cumulative', range: [0, 100], baseline: 0, decay: { mode: 'none' }, formula: '{最近被回复次数} * 0.1', llmAdjustable: false }), 'utf-8');
  const tuning2 = new TuningService(dataDir);
  tuning2.load(WORLD);
  const e2 = new EntityRegistry().register({ userId: '9101', displayName: '测试', profile }, tuning2);
  e2.memory.push({ type: 'reply_received', from: 'u2', postId: 'p1', sentiment: 'hostile', at: T0 });
  e2.memory.push({ type: 'reply_received', from: 'u3', postId: 'p1', sentiment: 'hostile', at: T0 });
  tickParams(e2, 10, tuning2, T0);
  ok(close(e2.mood['黑红值']!, 2), `公式引用计数信号：被回复2次 ×0.1×10min → 黑红值=2 (${e2.mood['黑红值']?.toFixed(2)})`);

  // ---- 5) 枚举卡（docs/m5-enum-params.md）：一卡一文件写 variables/ ----
  writeFileSync(path.join(varsDir, '当前着装.json'), JSON.stringify({ kind: 'enum', values: ['常服', '旗袍', '浴衣'], baseline: '常服', llmAdjustable: true, updateHint: '她换了场合才更新。' }), 'utf-8');
  writeFileSync(path.join(varsDir, '近况.json'), JSON.stringify({ kind: 'enum', values: ['备考'], freeText: true, llmAdjustable: true }), 'utf-8');
  writeFileSync(path.join(varsDir, '开放文本.json'), JSON.stringify({ kind: 'enum', values: [] }), 'utf-8');
  const tuning3 = new TuningService(dataDir);
  tuning3.load(WORLD);
  const HANDLE3 = 'param_test3';
  const view3 = tuning3.viewFor(HANDLE3);
  ok(view3.get('当前着装')?.kind === 'enum' && view3.get('当前着装')?.enumDefault === '常服', '枚举卡解析（kind + 初始值）');
  const openText = view3.get('开放文本');
  ok(openText?.kind === 'enum' && openText.freeText === true && openText.enumDefault === '', '无候选值的文本卡 = 开放文本（自动自由填、初始值空）');
  ok(view3.enums().length === 3 && !view3.cumulative().some((m) => m.kind === 'enum'), '枚举不混进累积/派生清单');

  const e3 = new EntityRegistry().register(
    { userId: '9103', displayName: '测试3', profile: { ...profile, userId: 9103, handle: HANDLE3, drivingMode: 'half_llm' } },
    tuning3,
  );
  tickParams(e3, 1, tuning3, T0);
  ok(e3.vars['当前着装'] === '常服', `枚举缺省补齐进文本池 (${e3.vars['当前着装']})`);

  const r1 = applyParamOps(e3, [{ param: '当前着装', kind: 'set', value: '浴衣' }], tuning3);
  ok(r1.applied.length === 1 && e3.vars['当前着装'] === '浴衣' && r1.applied[0]!.before === '常服', 'set 应用（before/after 是文本值）');
  const r2 = applyParamOps(e3, [{ param: '当前着装', kind: 'set', value: '泳装' }], tuning3);
  ok(r2.rejected.length === 1 && e3.vars['当前着装'] === '浴衣', '候选集外的值被拒（未开自由填）');
  const r3 = applyParamOps(e3, [{ param: '近况', kind: 'set', value: '在准备漫展' }], tuning3);
  ok(r3.applied.length === 1 && e3.vars['近况'] === '在准备漫展', '自由填参数放行新文本');
  const r4 = applyParamOps(e3, [{ param: '当前着装', kind: 'delta', level: '小', direction: 'up' }], tuning3);
  ok(r4.rejected.length === 1, '枚举卡拒绝 delta 操作');
  const r5 = applyParamOps(e3, [{ param: 'valence', kind: 'set', value: '开心' }], tuning3);
  ok(r5.rejected.length === 1, '数值卡拒绝 set 操作');

  const opts = upBridgeOptions(view3);
  const enumOpt = opts.find((o) => o.param === '当前着装');
  ok(enumOpt?.setValues?.length === 3 && enumOpt.levels.length === 0, '上行桥选项带枚举候选值（无档位）');
  const statusMsg = buildStatusUserMessage(e3, tuning3, opts, { eventDesc: '她说晚上去温泉。' });
  ok(statusMsg.includes('她换了场合才更新') && statusMsg.includes('常服/旗袍/浴衣') && statusMsg.includes('current "浴衣"'), 'Status 参数行含现值、候选值与作者更新规则');

  // 枚举 band 命中：值全等命中、没写的值静默不注入（消费侧单点 pickEnumBand）。
  const bands = [{ value: '浴衣', behavior: '你现在穿着温泉浴衣。' }, { min: 0, max: 100, behavior: '数值档不参与' }];
  ok(pickEnumBand('浴衣', bands)?.behavior === '你现在穿着温泉浴衣。', '枚举 band 值全等命中');
  ok(pickEnumBand('常服', bands) === undefined, '没写该值的档静默不注入');

  // 半 LLM 回写保障（设计 §7）：事件攒批收 half_llm → 满足条件打包入队。
  const fake = { tasks: [] as WritebackTask[], enqueue(t: WritebackTask) { this.tasks.push(t); } };
  const ev: StatusEvent = { kind: 'reply_received', simTime: T0, description: '有人回了她' };
  recordNpcEvent(e3, ev, fake as unknown as StatusWritebackQueue, tuning3);
  ok(e3.flags.pendingStatusEvents.length === 1, '半 LLM 事件进待回写列表');
  maybeFlushStatusEvents(e3, fake as unknown as StatusWritebackQueue, tuning3, T0 + 24 * 3_600_000);
  ok(fake.tasks.length === 1 && e3.flags.pendingStatusEvents.length === 0, '半 LLM 攒批满足条件即打包入队（回写保障钉死）');

  // ---- 6) 视图合成 / 世界 appliesTo 名单过滤 / 角色重写（枚举按值合并·数值整组替换）/ 私有卡 ----
  // 当前着装 世界卡加一档「浴衣→泡汤」（供验证角色重写「按值合并」时出厂/世界卡的其他值档仍命中）。
  writeFileSync(path.join(varsDir, '当前着装.json'), JSON.stringify({
    kind: 'enum', values: ['常服', '浴衣'], baseline: '常服', llmAdjustable: true,
    bands: [{ value: '浴衣', name: '泡汤', behavior: '你现在穿着浴衣。' }],
  }), 'utf-8');
  // 世界卡「限定卡」只对名单内角色适用（appliesTo）。
  writeFileSync(path.join(varsDir, '限定卡.json'), JSON.stringify({
    kind: 'cumulative', range: [0, 100], baseline: 10, appliesTo: ['insider_h'],
    bands: [{ min: 0, max: 100, name: '内部', behavior: '只有名单内的人有这张卡。' }],
  }), 'utf-8');
  // 角色 insider_h 的重写 + 私有卡（含与既有卡撞 key 的私有卡，应被忽略）。
  const insiderDir = path.join(worldDir, 'npcs', 'insider_h');
  mkdirSync(insiderDir, { recursive: true });
  writeFileSync(path.join(insiderDir, 'variables.json'), JSON.stringify({
    overrides: {
      当前着装: { values: ['常服', '浴衣', '工装围裙'], bands: [{ value: '工装围裙', name: '干活', behavior: '你穿着工装围裙在干活。' }] },
      valence: { bands: [{ min: 0, max: 100, name: '独档', behavior: '角色重写把心情做成一整档。' }] },
    },
    cards: {
      私房卡: { kind: 'enum', values: ['甲', '乙'], baseline: '甲', llmAdjustable: true },
      当前着装: { kind: 'enum', values: ['撞名'], baseline: '撞名', llmAdjustable: true },
    },
  }), 'utf-8');

  const tuning6 = new TuningService(dataDir);
  tuning6.load(WORLD);
  const viewI = tuning6.viewFor('insider_h');
  const viewO = tuning6.viewFor('plain_h'); // 名单外、无角色文件

  ok(viewI.has('限定卡'), '世界卡 appliesTo：名单内角色看得到限定卡');
  ok(!viewO.has('限定卡'), '世界卡 appliesTo：名单外角色看不到限定卡');
  ok((viewI.get('当前着装')?.values ?? []).includes('工装围裙'), '角色重写：候选值换衣柜（新增工装围裙）');
  ok(pickEnumBand('工装围裙', viewI.get('当前着装')!.bands)?.name === '干活', '角色重写：新增值档命中重写话术');
  ok(pickEnumBand('浴衣', viewI.get('当前着装')!.bands)?.name === '泡汤', '角色重写：枚举 band 按值合并（世界卡原有的浴衣档仍命中）');
  ok(JSON.stringify(viewO.get('当前着装')?.values) === JSON.stringify(['常服', '浴衣']), '角色重写只作用于该角色（其他角色看世界卡原候选集）');
  ok(viewI.get('valence')?.bands.length === 1 && viewI.get('valence')?.bands[0]?.name === '独档', '角色重写：数值卡 band 整组替换');
  ok(viewO.get('valence')?.bands.length === 3, '数值卡 band 整组替换只作用于该角色（其他角色看出厂三档）');
  ok(viewI.has('私房卡'), '私有卡：只有该角色有');
  ok(!viewO.has('私房卡'), '私有卡不外溢到其他角色');
  ok(!(viewI.get('当前着装')?.values ?? []).includes('撞名'), '私有卡与既有卡撞 key 被忽略（该用重写）');
  ok(upBridgeOptions(viewI).some((o) => o.param === '私房卡') && !upBridgeOptions(viewO).some((o) => o.param === '私房卡'), 'upBridgeOptions(view) 按角色出各自候选集');
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
