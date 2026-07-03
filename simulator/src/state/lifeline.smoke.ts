import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { LifeIntent, LifeLineEntry } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from './npc-state-store.js';
import { readLifelineBaseline, readNarrative, narrativeEventsFor } from './lifeline-baseline.js';

/**
 * 生活线数据地基冒烟（纯本地）：
 *  life_line / life_intent 表——建条目→存→读回→归档→意向增删改查全链；
 *  作者基线文件——lifeline.yaml（初始生活线+剧情引导、时间字符串解析、缺字段跳过）与
 *  narrative.yaml（旁白事件、预埋将来不可见、endsAt 过期不喂、involves 过滤）。
 * 跑：npm run smoke:lifeline -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'lifeline-smoke';
const HANDLE = 'aeri_lf';
const UID = '9101';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

const NOW = Date.parse('2026-07-03T12:00:00');

try {
  // —— 基线文件 fixture ——
  writeFileSync(path.join(npcDir, 'lifeline.yaml'), [
    'guidance: |',
    '  月底有 CP 展，这个月主线是备展。',
    'lines:',
    '  - id: naginata',
    '    title: 赶工雷电将军的薙刀道具',
    '    status: 泡沫板已切完形，这两天在上腻子打磨，进度比计划慢半天，有点急但整体可控。打算做完发九图。',
    '    startedAt: 2026-06-28 20:00',
    '  - id: family',
    '    title: 家里在催相亲',
    '    status: 妈妈这周又打了两个电话，她烦但没跟任何网友提过，只会在情绪差的时候莫名其妙丧一下。',
    '    visibility: private',
    '  - id: old-prop',
    '    title: 三月做过的旧道具',
    '    status: 三月为约拍赶过一把西洋剑，海绵垫刀刃，成品一般但约拍效果不错。',
    '    startedAt: 2026-03-10 20:00',
    '    updatedAt: 2026-03-15 20:00',
    '    archived: true',
    '    archivedAt: 2026-03-15 21:00',
    '    archiveSummary: 3 月为约拍赶工西洋剑，成品一般约拍效果好',
    '  - title: 缺状态的坏条目',
  ].join('\n'), 'utf-8');
  writeFileSync(path.join(worldDir, 'narrative.yaml'), [
    'events:',
    '  - id: expo',
    '    title: CP 展临近',
    '    text: 本市最大的同人展月底开幕，圈内都在备展，摊位表已公布。',
    '    startsAt: 2026-07-01',
    '  - id: scandal',
    '    title: 主办方暴雷（预埋）',
    '    text: 展会主办方将被曝挪用摊位费跑路。',
    '    startsAt: 2026-07-20',
    '  - id: old-drama',
    '    title: 上月旧瓜',
    '    text: 上个月的圈内争议，已翻篇。',
    '    startsAt: 2026-06-01',
    '    endsAt: 2026-06-20',
    '  - id: other-only',
    '    title: 只波及别人的事',
    '    text: 某摄影师接了个大单。',
    '    startsAt: 2026-07-01',
    '    involves: [kira_photo]',
  ].join('\n'), 'utf-8');

  // ---- 基线解析 ----
  const base = readLifelineBaseline(dataDir, WORLD, HANDLE, NOW);
  ok(base.guidance?.includes('备展') === true, '剧情引导读到');
  ok(base.lines.length === 3, `坏条目（缺 status）被跳过，读到 ${base.lines.length} 条`);
  const oldProp = base.lines.find((l) => l.id === 'old-prop')!;
  ok(oldProp.archived === true && oldProp.archivedAt === Date.parse('2026-03-15 21:00') && oldProp.archiveSummary?.includes('西洋剑') === true, '作者可预写归档旧事（垫历史，长尾检索素材）');
  const nag = base.lines.find((l) => l.id === 'naginata')!;
  ok(nag.startedAt === Date.parse('2026-06-28 20:00'), '时间字符串解析为模拟毫秒');
  ok(base.lines.find((l) => l.id === 'family')?.visibility === 'private', '私密标记读到');
  ok(base.lines.find((l) => l.id === 'family')!.startedAt === NOW, '缺 startedAt 按当前模拟时间缺省');

  // ---- 旁白解析与过滤 ----
  const events = readNarrative(dataDir, WORLD);
  ok(events.length === 4, `旁白读到 ${events.length} 条`);
  const visible = narrativeEventsFor(events, HANDLE, NOW);
  ok(visible.some((e) => e.id === 'expo'), '进行中的公共事件可见');
  ok(!visible.some((e) => e.id === 'scandal'), '预埋将来（startsAt 未到）不可见——隔离');
  ok(!visible.some((e) => e.id === 'old-drama'), 'endsAt 已过的不再喂');
  ok(!visible.some((e) => e.id === 'other-only'), 'involves 不含本角色的不喂');
  ok(narrativeEventsFor(events, 'kira_photo', NOW).some((e) => e.id === 'other-only'), 'involves 命中的角色能看到');

  // ---- 库：灌库判空 + CRUD + 归档 ----
  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  ok(!store.hasLifeLines(UID), '灌库前判空为假');
  for (const line of base.lines) store.upsertLifeLine(UID, line);
  ok(store.hasLifeLines(UID), '灌库后判空为真（重复灌会被跳过）');
  let lines = store.listLifeLines(UID);
  ok(lines.length === 2 && lines[0]!.id === 'naginata', '读回进行中条目（按开始时间升序）');

  // 推进一条线
  store.upsertLifeLine(UID, { ...nag, status: '打磨完了！明天上色，周末交货。', updatedAt: NOW + 3_600_000 });
  lines = store.listLifeLines(UID);
  ok(lines.find((l) => l.id === 'naginata')?.status.includes('明天上色') === true, '推进（upsert）改写现状叙述');

  // 归档
  store.upsertLifeLine(UID, {
    ...lines.find((l) => l.id === 'naginata')!,
    archived: true, archivedAt: NOW + 7_200_000,
    archiveSummary: '为漫展赶工薙刀，通宵三天完成，发图反响好',
  });
  ok(store.listLifeLines(UID).length === 1, '归档后不再出现在进行中列表');
  const all = store.listLifeLines(UID, { includeArchived: true });
  ok(all.length === 3 && all.find((l) => l.id === 'naginata')?.archiveSummary?.includes('通宵三天') === true, '含归档列表带一行索引（含基线预写的归档旧事）');

  // ---- 意向表 CRUD ----
  const intent: LifeIntent = { id: 'i1', dueAt: NOW + 8 * 3_600_000, note: '晚上发九图交货帖', lineId: 'naginata', status: 'pending', createdAt: NOW };
  store.upsertIntent(UID, intent);
  store.upsertIntent(UID, { id: 'i2', dueAt: NOW + 2 * 3_600_000, note: '中午随便发条碎碎念', status: 'pending', createdAt: NOW });
  let intents = store.listIntents(UID);
  ok(intents.length === 2 && intents[0]!.id === 'i2', '待发意向按到点时间升序');
  store.setIntentStatus(UID, 'i2', 'done');
  intents = store.listIntents(UID);
  ok(intents.length === 1 && intents[0]!.id === 'i1', '标已发后不再出现在待发列表');
  ok(store.listIntents(UID, { status: 'all' }).length === 2, 'status=all 列全部');

  // ---- 持久化位：blob 往返 lastLifeRunAt / scheduleOverride ----
  const persona = { combativeness: 50, partisanship: 50, chaosSeeking: 50, slangDensity: 0.5, egoSize: 50, insecurity: 50, socialNeed: 50, attentionSpan: 50 };
  const fakeEntity = {
    profile: { userId: UID, handle: HANDLE, persona },
    mood: { energy: 50, valence: 0, volatility: 30, boredom: 30, confidence: 50 },
    relationships: new Map(), memory: [], sceneSeen: new Map(), attention: null,
    activity: { state: 'Offline', enteredAt: NOW },
    recentEvents: [],
    scheduleOverride: { activeHours: new Array(24).fill(1), until: NOW + 24 * 3_600_000 },
    flags: { lastPostAt: 1, lastLifeRunAt: NOW, lastBeefEndAt: 0, syntheticFollowers: 0, seen: new Set(), liked: new Set(), agentBusy: false, lastStatusWritebackAt: 0, pendingStatusEvents: [] },
  } as never;
  store.flush([fakeEntity], NOW, true);
  const fresh = {
    ...(fakeEntity as Record<string, unknown>),
    mood: { energy: 50, valence: 0, volatility: 30, boredom: 30, confidence: 50 },
    scheduleOverride: null,
    flags: { lastPostAt: 0, lastLifeRunAt: 0, lastBeefEndAt: 0, syntheticFollowers: 0, seen: new Set(), liked: new Set(), agentBusy: false, lastStatusWritebackAt: 0, pendingStatusEvents: [] },
  } as never;
  store.loadInto([fresh], NOW, 1);
  const f = fresh as { flags: { lastLifeRunAt: number }; scheduleOverride: { until: number } | null };
  ok(f.flags.lastLifeRunAt === NOW, 'lastLifeRunAt 落盘并读回');
  ok(f.scheduleOverride?.until === NOW + 24 * 3_600_000, '作息临时覆盖落盘并读回');
  store.close();
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
