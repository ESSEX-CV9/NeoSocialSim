import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { StoryRunResponse } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { buildStoryUserMessage, type StoryBriefing } from '../agents/story.js';
import { GmDirector, type StoryRunnerLike } from './gm-director.js';
import { readGmConfig } from './gm-config.js';
import { appendGmRecentRun, readGmRecentRuns, KV_LAST_STORY_RUN, type StoryTrigger } from './story-runner.js';

/**
 * 自动导演冒烟（纯本地，fixture 现写现清，零 LLM，假真实时钟）：
 *  A 配置读取（缺文件=关 / enabled / 方针裁剪）；
 *  B 唤醒判定（关不醒 / 首轮基线 / 节律触发 / 真实间隔闸 / 每日上限与跨日恢复 / 事件到点携带与水位 /
 *    被拦不丢事件 / 失败不推进有退避 / 手动重置节律）；
 *  C 简报块（方针 / 自动触发 / 最近运行摘要三块渲染与缺省不渲染、环形记录封顶）；
 *  D status() 状态行。
 * 跑：npm run smoke:gm -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'gm-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const SIM0 = Date.parse('2026-07-10T12:00:00');
const H = 3_600_000;
const MIN = 60_000;
const fmt = (ms: number): string => {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function run(): Promise<void> {
  // 世界 tuning：把每日上限压小便于断言（其余键吃全局缺省）
  writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({ gm: { dailyMaxRuns: 3 } }), 'utf-8');
  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);

  // 假 StoryRunner：记录每次调用，结果可编
  const calls: Array<{ simNow: number; trigger: StoryTrigger }> = [];
  let nextResult: StoryRunResponse = { ok: true, applied: ['写旁白「发布会」'], summary: '排了一件事' };
  const runner: StoryRunnerLike = {
    runNow: (_req, simNow, trigger) => { calls.push({ simNow, trigger }); return Promise.resolve(nextResult); },
  };
  // 假真实时钟
  let realNow = Date.parse('2026-07-10T08:00:00');
  const gm = new GmDirector(tuning, store, dataDir, () => runner, () => realNow);
  const gmFile = path.join(worldDir, 'gm.json');

  console.log('A. 配置读取');
  ok(readGmConfig(dataDir, WORLD).enabled === false, 'A1 缺 gm.json = 关');
  writeFileSync(gmFile, JSON.stringify({ enabled: true, standingGuidance: '  日常向为主，大事一个月一件。  ' }), 'utf-8');
  const cfgOn = readGmConfig(dataDir, WORLD);
  ok(cfgOn.enabled && cfgOn.standingGuidance === '日常向为主，大事一个月一件。', 'A2 enabled 与方针（裁剪首尾空白）读出');
  writeFileSync(gmFile, JSON.stringify({ enabled: false }), 'utf-8');

  console.log('B. 唤醒判定');
  ok((await gm.maybeWake(SIM0)) === null && store.getWorldKv('gm.eventWatermarkSim') === null, 'B1 关着不醒、不立基线');
  writeFileSync(gmFile, JSON.stringify({ enabled: true }), 'utf-8');
  ok((await gm.maybeWake(SIM0)) === null, 'B2 开着首轮只立基线不触发');
  ok(store.getWorldKv('gm.eventWatermarkSim') === String(SIM0) && store.getWorldKv('gm.cadenceBaseSim') === String(SIM0), 'B3 水位与节律基线 = 当下');
  ok((await gm.maybeWake(SIM0 + 10 * H)) === null && calls.length === 0, 'B4 节律未到（10 < 36 模拟小时）不触发');

  let r = await gm.maybeWake(SIM0 + 37 * H);
  ok(r === 'cadence' && calls.length === 1, 'B5 节律到时触发 cadence');
  const t5 = calls[0]!.trigger;
  ok(t5.kind === 'cadence' && Math.abs(t5.sinceH - 37) < 0.01, 'B6 触发带距上次运行的模拟小时数');
  ok(store.getWorldKv('gm.eventWatermarkSim') === String(SIM0 + 37 * H), 'B7 成功后水位推进到当下');
  ok(JSON.parse(store.getWorldKv('gm.dailyRuns')!).count === 1, 'B8 当日计数 +1');
  // 假 StoryRunner 不写 lastRun/环形记录（真 Runner 收工才写）——手工补齐，模拟真实收工效果
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 37 * H));

  realNow += 10 * MIN;
  ok((await gm.maybeWake(SIM0 + 80 * H)) === null && calls.length === 1, 'B9 真实间隔闸（10 < 30 分钟）拦住，节律已到也不跑');
  realNow += 21 * MIN;
  ok((await gm.maybeWake(SIM0 + 80 * H)) === 'cadence' && calls.length === 2, 'B10 真实间隔过了即触发');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 80 * H));

  realNow += 31 * MIN;
  ok((await gm.maybeWake(SIM0 + 120 * H)) === 'cadence', 'B11 第三次触发（当日 3/3）');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 120 * H));
  realNow += 31 * MIN;
  ok((await gm.maybeWake(SIM0 + 160 * H)) === null && calls.length === 3, 'B12 每日上限（3）拦住');
  realNow += 24 * H;
  ok((await gm.maybeWake(SIM0 + 160 * H)) === 'cadence' && calls.length === 4, 'B13 跨真实自然日自动恢复');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 160 * H));

  // 事件到点：startsAt 在水位之后、当下之前
  writeFileSync(path.join(worldDir, 'narrative.yaml'), [
    'events:',
    '  - id: old',
    '    title: 早已公开的旧事',
    '    text: 水位之前就有。',
    `    startsAt: ${fmt(SIM0 - 24 * H)}`,
    '  - id: crash',
    '    title: 星纬发布会翻车',
    '    text: 样张被扒出是单反拍的。',
    `    startsAt: ${fmt(SIM0 + 165 * H)}`,
    '  - id: future',
    '    title: 还没到的预埋',
    '    text: 未来才发生。',
    `    startsAt: ${fmt(SIM0 + 400 * H)}`,
  ].join('\n'), 'utf-8');
  realNow += 31 * MIN;
  r = await gm.maybeWake(SIM0 + 166 * H);
  const evTrigger = calls[calls.length - 1]!.trigger;
  ok(r === 'event' && evTrigger.kind === 'event', 'B14 事件到点触发 event（节律未到也触发）');
  ok(evTrigger.kind === 'event' && evTrigger.dueEvents.length === 1 && evTrigger.dueEvents[0]!.title === '星纬发布会翻车', 'B15 只携带越过水位的那批（旧事与未来预埋不算）');
  ok(store.getWorldKv('gm.eventWatermarkSim') === String(SIM0 + 166 * H), 'B16 事件运行成功后水位推进');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 166 * H));

  // 被拦不丢事件：新事件到点但真实间隔没过 → 不跑；间隔过了补跑同一批
  writeFileSync(path.join(worldDir, 'narrative.yaml'), [
    'events:',
    '  - id: reply2',
    '    title: 官方回应又点着了',
    '    text: 声明避重就轻。',
    `    startsAt: ${fmt(SIM0 + 167 * H)}`,
  ].join('\n'), 'utf-8');
  const callsBefore = calls.length;
  ok((await gm.maybeWake(SIM0 + 168 * H)) === null && calls.length === callsBefore, 'B17 事件到点但真实间隔没过：拦住');
  realNow += 31 * MIN;
  r = await gm.maybeWake(SIM0 + 168 * H);
  const evT2 = calls[calls.length - 1]!.trigger;
  ok(r === 'event' && evT2.kind === 'event' && evT2.dueEvents[0]!.title === '官方回应又点着了', 'B18 水位没动、间隔一过事件补跑不丢');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 168 * H));

  // 失败不推进：预算/在飞等失败 → 水位、计数、状态行都不动；且尝试占一个间隔窗口（退避）
  nextResult = { ok: false, error: '「剧情推演」环节没有可用模型（LLM 配置或预算闸）' };
  realNow += 24 * H; // 新的一天，计数清零
  const wmBefore = store.getWorldKv('gm.eventWatermarkSim');
  const dailyRawBefore = store.getWorldKv('gm.dailyRuns');
  ok((await gm.maybeWake(SIM0 + 210 * H)) === null, 'B19 运行失败返回 null');
  ok(store.getWorldKv('gm.eventWatermarkSim') === wmBefore, 'B20 失败不推水位');
  ok(store.getWorldKv('gm.dailyRuns') === dailyRawBefore, 'B21 失败不计数');
  const callsAfterFail = calls.length;
  ok((await gm.maybeWake(SIM0 + 210 * H)) === null && calls.length === callsAfterFail, 'B22 失败后的重试被间隔窗口退避（不每轮硬撞）');
  nextResult = { ok: true, applied: [], summary: '世界很平静' };

  // 手动重置节律：模拟作者刚手动跑过（story.lastRunAtSim 拨到当下）
  realNow += 31 * MIN;
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 210 * H));
  ok((await gm.maybeWake(SIM0 + 220 * H)) === null, 'B23 手动跑过即重置节律起点（10 < 36 小时不触发）');
  ok((await gm.maybeWake(SIM0 + 250 * H)) === 'cadence', 'B24 重置起点后满 36 小时照常触发');
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 250 * H));

  console.log('C. 简报块与环形记录');
  const base: StoryBriefing = {
    worldTitle: '潮汐', worldDesc: '现代中文互联网',
    narrative: [], topics: [], characters: [], concerns: [], loreIndex: [],
    nowSim: SIM0, sinceLastRunH: 12,
  };
  const manual = buildStoryUserMessage(tuning, { ...base, guidance: '给数码圈排点事', standingGuidance: '日常向为主' });
  ok(manual.includes('<standing_guidance>') && manual.includes('日常向为主'), 'C1 长期方针块渲染（手动运行也带）');
  ok(!manual.includes('<auto_trigger>') && !manual.includes('<recent_runs>'), 'C2 手动无自动触发块、无记录时无最近运行块');
  const auto = buildStoryUserMessage(tuning, {
    ...base,
    autoReason: 'Automatic run — cadence: about 37.0 in-world hours have passed since the last story run.',
    recentRuns: [{ atSim: SIM0 - 40 * H, trigger: 'cadence', summary: '写旁白「发布会」' }],
  });
  ok(auto.includes('<auto_trigger>') && auto.includes('37.0 in-world hours'), 'C3 自动触发原因块渲染');
  ok(auto.includes('<recent_runs>') && auto.includes('写旁白「发布会」') && auto.includes('cadence'), 'C4 最近运行摘要块渲染');
  for (let i = 0; i < 12; i++) appendGmRecentRun(store, { atSim: SIM0 + i * H, trigger: 'cadence', summary: `第${i}次` });
  const ring = readGmRecentRuns(store);
  ok(ring.length === 10 && ring[0]!.summary === '第2次' && ring[9]!.summary === '第11次', 'C5 环形记录封顶 10 条、留最新');

  console.log('D. status()');
  const st = gm.status();
  ok(st.enabled === true && st.dailyMaxRuns === 3, 'D1 开关与每日上限');
  ok(st.lastAutoRun !== null && st.lastAutoRun!.trigger === 'cadence', 'D2 上次自动运行状态行在');
  ok(st.nextCadenceAtSim === SIM0 + 250 * H + 36 * H, 'D3 下次节律预计 = 上次运行 + 节律间隔');
  writeFileSync(gmFile, JSON.stringify({ enabled: false }), 'utf-8');
  ok(gm.status().enabled === false, 'D4 状态跟随 gm.json 现读（关掉即显示关）');

  store.close?.();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:gm ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
