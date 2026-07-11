import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { LLMProvider, LLMResponse } from '../llm/types.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { readLifelineBaseline } from '../state/lifeline-baseline.js';
import { TraceSink } from '../trace/trace-sink.js';
import { LifeRunner } from '../systems/life-runner.js';
import { buildLifeSystem, buildLifeUserMessage, lifeToolDefs } from './life.js';

/**
 * 生活线推演冒烟（纯本地，scripted FakeProvider）：
 *  节奏判定（first/cadence/gap/isStale）；工具闭集全走一遍（推进/新开/归档/重排意向/改作息）
 *  并断言真落库；意向整体替换语义；简报含引导/可闻旁白/私密线、预埋旁白不可见；
 *  审计落 gm_agent_log（kind='life'，detail 可回放）。
 * 跑：npm run smoke:life -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

/** 脚本化推演：第1轮 推进+重排意向+改作息；第2轮 新开+归档；第3轮 收尾总结。 */
class FakeLifeProvider implements LLMProvider {
  calls = 0;
  chat(): Promise<LLMResponse> {
    this.calls++;
    if (this.calls === 1) {
      return Promise.resolve({
        content: [
          { type: 'tool_use', id: 't1', name: 'update_line', input: { id: 'naginata', status: '打磨完了！今晚上色，明天交货，累但兴奋。' } },
          { type: 'tool_use', id: 't2', name: 'set_intents', input: { intents: [{ inHours: 2, note: '发打磨完工的进度帖', lineId: 'naginata' }, { inHours: 9, note: '深夜碎碎念' }] } },
          { type: 'tool_use', id: 't3', name: 'adjust_schedule', input: { activeHours: new Array(24).fill(1), untilInHours: 12 } },
        ],
        stopReason: 'tool_use', usage,
      });
    }
    if (this.calls === 2) {
      return Promise.resolve({
        content: [
          { type: 'tool_use', id: 't4', name: 'open_line', input: { id: 'expo-prep', title: '为漫展摊位做周边', status: '听说漫展月底开幕，开始画贴纸稿，第一版明天出。' } },
          { type: 'tool_use', id: 't5', name: 'close_line', input: { id: 'naginata', summary: '为漫展赶工薙刀，通宵三天完成' } },
        ],
        stopReason: 'tool_use', usage,
      });
    }
    return Promise.resolve({ content: [{ type: 'text', text: '日子推进：薙刀收尾、开始备周边，今晚排了两条帖。' }], stopReason: 'end_turn', usage });
  }
}

const fakeApi = { getUserPosts: () => Promise.resolve({ items: [], nextCursor: null }) } as unknown as ApiClient;

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'life-smoke';
const HANDLE = 'aeri_life';
const UID = '9201';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

const NOW = Date.parse('2026-07-03T20:00:00');

async function run(): Promise<void> {
  writeFileSync(path.join(npcDir, 'character.yaml'), '人格特质:\n  - 顶流 coser，务实\n', 'utf-8');
  writeFileSync(path.join(npcDir, 'lifeline.yaml'), [
    'guidance: 月底有 CP 展，这个月主线是备展。',
    'lines:',
    '  - id: naginata',
    '    title: 赶工雷电将军的薙刀道具',
    '    status: 上腻子打磨中，进度慢半天。',
    '    startedAt: 2026-06-28 20:00',
    '  - id: family',
    '    title: 家里在催相亲',
    '    status: 烦，没跟网友提过。',
    '    visibility: private',
  ].join('\n'), 'utf-8');
  writeFileSync(path.join(worldDir, 'narrative.yaml'), [
    'events:',
    '  - id: expo',
    '    title: CP 展临近',
    '    text: 本市最大的同人展月底开幕，圈内都在备展。',
    '    startsAt: 2026-07-01',
    '  - id: scandal',
    '    title: 主办方暴雷',
    '    text: 展会主办方将被曝跑路。',
    '    startsAt: 2026-07-20',
  ].join('\n'), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  const trace = new TraceSink(dataDir);
  trace.setWorld(WORLD);

  const profile: NpcProfile = {
    userId: 9201, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: -20, morality: 10 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: UID, displayName: 'Aeri', profile }, tuning);
  e.auth = { token: 'tok', expiresAt: Date.now() + 3600_000 };

  // 灌基线（模拟 switchWorld 的灌库步）
  const base = readLifelineBaseline(dataDir, WORLD, HANDLE, NOW - 5 * 24 * 3_600_000);
  for (const line of base.lines) store.upsertLifeLine(UID, line);
  // 预置一条旧的待发意向（断言"整体替换"）
  store.upsertIntent(UID, { id: 'old-1', dueAt: NOW + 3_600_000, note: '旧计划', status: 'pending', createdAt: NOW - 3_600_000 });

  const provider = new FakeLifeProvider();
  const resolver: LlmResolver = { resolve: () => ({ provider, model: 'fake' }), media: () => ({ captionEnabled: false, directVision: false }) };
  const scheduler = new LLMScheduler();
  const runner = new LifeRunner(resolver, scheduler, tuning, trace, store, fakeApi, dataDir);

  // ---- 节奏判定 ----
  ok(runner.reasonFor(e, NOW) === 'first', '从未推演过 → first');
  ok(runner.isStale(e, NOW), '从未推演过 → 发帖前视为陈旧');
  const pureSimE = { ...e, profile: { ...e.profile, drivingMode: 'pure_sim' as const } };
  ok(runner.reasonFor(pureSimE as typeof e, NOW) === null, 'pure_sim 不推演（生活线归核心 NPC）');

  // ---- 半 LLM 推演面（清单 #12：核心 NPC 都有线下叙事；发帖计划面剥除——调度归引擎）----
  const halfE = { ...e, profile: { ...e.profile, drivingMode: 'half_llm' as const } };
  ok(runner.reasonFor(halfE as typeof e, NOW) === 'first', '半 LLM 也推演（life.halfLlmEnabled 默认开）');
  writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({ life: { halfLlmEnabled: false } }), 'utf-8');
  const tuningOff = new TuningService(dataDir);
  tuningOff.load(WORLD);
  const runnerOff = new LifeRunner(resolver, scheduler, tuningOff, trace, store, fakeApi, dataDir);
  ok(runnerOff.reasonFor(halfE as typeof e, NOW) === null, 'life.halfLlmEnabled=false → 半 LLM 不推演');
  ok(runnerOff.reasonFor(e, NOW) === 'first', '开关只管半 LLM，纯 LLM 照常');
  rmSync(path.join(worldDir, 'tuning.json'), { force: true });
  ok(lifeToolDefs().some((d) => d.name === 'set_intents') && lifeToolDefs(false).every((d) => d.name !== 'set_intents'),
    '半 LLM 工具面无 set_intents（纯 LLM 有）');
  ok(buildLifeSystem({ contentLanguage: 'Chinese' }).includes('posting plan')
    && !buildLifeSystem({ contentLanguage: 'Chinese', plansOwnPosts: false }).includes('posting plan'),
    '系统提示词按 plansOwnPosts 剥除发帖计划文案');

  // ---- 简报组装（含引导/可闻旁白/私密线；预埋旁白不可见）----
  const briefing = {
    personaText: '人设X',
    guidance: base.guidance ?? '',
    live: { nowSim: NOW, selfPosts: [], lifeLines: store.listLifeLines(UID) },
    archivedSummaries: [],
    narrative: [{ id: 'expo', title: 'CP 展临近', text: '本市最大的同人展月底开幕。', startsAt: NOW - 24 * 3_600_000 }],
    pendingIntents: store.listIntents(UID),
    reason: 'first' as const,
  };
  const msg = buildLifeUserMessage(e, tuning, briefing, NOW);
  ok(msg.includes('备展') && msg.includes('CP 展临近'), '简报含剧情引导与可闻旁白');
  ok(msg.includes('相亲') && msg.includes('private'), '简报含私密线（推演是她的内心视角）');
  ok(msg.includes('旧计划'), '简报含现有待发计划');
  ok(!msg.includes('暴雷'), '预埋将来的旁白不进简报');
  const msgHalf = buildLifeUserMessage(halfE as typeof e, tuning, briefing, NOW);
  ok(!msgHalf.includes('posting plan') && !msgHalf.includes('旧计划'), '半 LLM 简报：任务文案不提发帖计划、无待发计划块');

  // ---- 真跑一轮（工具闭集全链落库）----
  const result = await runner.runNow(e, NOW, 'first');
  ok(result !== null && result.toolCalls === 5, `推演跑完（工具调用 ${result?.toolCalls}）`);
  const lines = store.listLifeLines(UID, { includeArchived: true });
  ok(lines.find((l) => l.id === 'naginata')?.archived === true && lines.find((l) => l.id === 'naginata')?.archiveSummary?.includes('通宵三天') === true, 'update→close：薙刀线推进后归档带一行索引');
  ok(lines.find((l) => l.id === 'expo-prep')?.status.includes('贴纸') === true, 'open_line：新线开出（旁白以她的视角落进生活线）');
  const intents = store.listIntents(UID);
  ok(intents.length === 2 && intents[0]!.note.includes('打磨完工'), '意向整体替换：新计划 2 条');
  ok(store.listIntents(UID, { status: 'all' }).find((i) => i.id === 'old-1')?.status === 'skipped', '旧待发计划被标 skipped');
  ok(e.scheduleOverride?.until === NOW + 12 * 3_600_000, '作息临时覆盖生效（12 小时后到期）');
  ok(e.flags.lastLifeRunAt === NOW, 'lastLifeRunAt 已刷新');

  // ---- 节奏判定（推演后）----
  ok(runner.reasonFor(e, NOW + 3_600_000) === null, '刚推演过 → 不再触发');
  ok(runner.reasonFor(e, NOW + 25 * 3_600_000) === 'cadence', '过一天 → cadence');
  ok(runner.reasonFor(e, NOW + 48 * 3_600_000) === 'gap', '停机跳过一段 → gap');
  ok(!runner.isStale(e, NOW + 3_600_000) && runner.isStale(e, NOW + 37 * 3_600_000), '陈旧判定按 staleBeforePostSimHours');

  // ---- 审计：gm_agent_log 可回放 ----
  trace.close();
  const db = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const row = db.prepare("SELECT * FROM gm_agent_log WHERE kind = 'life' ORDER BY id DESC LIMIT 1").get() as
    | { kind: string; task_label: string; summary: string; detail: string } | undefined;
  db.close();
  ok(!!row && row.task_label === `Life:@${HANDLE}`, 'gm_agent_log 落了 kind=life 的审计行');
  const detail = row ? JSON.parse(row.detail) as { userMessage: string; log: unknown[]; applied: string[] } : null;
  ok(!!detail && detail.userMessage.includes('薙刀') && detail.log.length >= 5 && detail.applied.length === 5, '审计 detail 含完整提示词与工具链（可回放）');

  store.close();
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
