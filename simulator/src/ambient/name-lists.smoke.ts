import path from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { AmbientRoster } from './ambient-roster.js';
import type { ApiClient } from '../api-client.js';
import type { AmbientRosterFile } from './types.js';

/**
 * 氛围号名单冒烟（docs/m5-ambient-name-lists.md；自带 fixture 现写现清）：
 *  A 名单货源——现造从名单抽名：模板填充（{名字}+extra 槽）、派系预填 pro、style='list'+来源标记、撞名补数字尾；
 *  B 不放回——连续现造名字不重复；名单抽干且回落关闭时不再造（宁缺毋滥）；语言不符的名单不参选；
 *  C 消耗账本——listConsumed 随名册落盘；重建名册重读后不重抽；
 *  D 回落开关——useGrammarFallback=true 时名单抽干回落身份语法（存盘现读即生效）；
 *  E mintWithSketch 合成素描——名单模板句在前 + LLM 素描接在后；
 *  F 预铸——premint 造到抽干为止、remaining 正确、重复预铸 0 建、查无名单报错。
 * 跑：npm run smoke:namelists -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

class FakeApi {
  nextId = 900;
  created: string[] = [];
  adminLoginAs(_t: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    return Promise.resolve({ token: `tok-${userId}`, userId, handle: 'x', displayName: 'x' });
  }
  adminCreateUser(_t: string, body: { handle: string; displayName: string }): Promise<{ id: number }> {
    this.created.push(body.handle);
    return Promise.resolve({ id: this.nextId++ });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'namelists-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const TROUPE_NAMES = [
  { d: '安娜', a: 'anna', extra: { 编号: '01' } },
  { d: '贝拉', a: 'bella', extra: { 编号: '02' } },
  { d: '卡拉', a: 'cara', extra: { 编号: '03' } },
];
const BASE_LISTS = {
  lists: [
    {
      id: 'troupe_a',
      label: '青叶剧团',
      factions: ['北团'],
      sketchTemplate: '{名字}（{编号}号），青叶剧团驻场演员',
      displayNameTemplate: '{名字}',
      names: TROUPE_NAMES,
    },
    {
      id: 'yoru_troupe',
      label: '夜组',
      language: 'ja',
      factions: ['夜组'],
      sketchTemplate: '{名字}、夜組の役者',
      names: [{ d: '嵐', a: 'arashi' }],
    },
  ],
};
function writeLists(doc: unknown): void {
  writeFileSync(path.join(worldDir, 'ambient-name-lists.json'), JSON.stringify(doc), 'utf-8');
}
writeLists(BASE_LISTS);

// 名册预置一个占用 handle 'anna' 的旧号（逼撞名分支）。
writeFileSync(path.join(worldDir, 'ambient-roster.json'), JSON.stringify({
  entries: [
    { userId: '11', handle: 'anna', displayName: '占位撞名号', language: 'zh', style: 'x', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [] },
  ],
}), 'utf-8');
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  ambient: { reuseIntervalSimMin: 60, anchorReuseIntervalSimMin: 5, historyCap: 3, historyExcerptChars: 40 },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);

/** 全员 threadUsed，逼 lease 走现造。 */
function allUsed(roster: AmbientRoster): Set<string> {
  return new Set(roster.list().map((e) => e.userId));
}

async function run(): Promise<void> {
  const api = new FakeApi();
  const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'admin', tuning, {});
  await roster.loadAndLogin();
  const simNow = 100 * 60_000;

  console.log('A. 名单货源');
  const p1 = await roster.lease(undefined, 'neutral', allUsed(roster), simNow, () => 0);
  const e1 = roster.list().find((e) => e.userId === p1?.profile.userId);
  ok(p1 !== null && e1 !== undefined, 'A1 名单在时现造走名单');
  ok(/^anna\d+$/.test(e1?.handle ?? ''), `A2 撞名自动补数字尾（@${e1?.handle}）`);
  ok(e1?.sketch === '安娜（01号），青叶剧团驻场演员', `A3 人设模板填充含 extra 槽（${e1?.sketch}）`);
  ok(e1?.displayName === '安娜', 'A4 昵称模板 {名字}');
  ok(JSON.stringify(e1?.pro) === '["北团"]' && e1?.style === 'list' && e1?.list === 'troupe_a', 'A5 派系预填 pro + style/list 标记');

  console.log('B. 不放回与语言过滤');
  const p2 = await roster.lease(undefined, 'neutral', allUsed(roster), simNow, () => 0);
  const p3 = await roster.lease(undefined, 'neutral', allUsed(roster), simNow, () => 0);
  const names = roster.list().filter((e) => e.list === 'troupe_a').map((e) => e.displayName).sort();
  ok(p2 !== null && p3 !== null && JSON.stringify(names) === JSON.stringify(['安娜', '贝拉', '卡拉'].sort()), `B1 三个名字全登场且不重复（${names.join('、')}）`);
  const p4 = await roster.lease(undefined, 'neutral', allUsed(roster), simNow, () => 0);
  ok(p4 === null, 'B2 中文名单抽干 + 回落关闭 → 不再造（ja 名单语言不符不参选）');

  console.log('C. 消耗账本');
  roster.persist();
  const onDisk = JSON.parse(readFileSync(path.join(worldDir, 'ambient-roster.json'), 'utf-8')) as AmbientRosterFile;
  ok((onDisk.listConsumed?.['troupe_a']?.length ?? 0) === 3, `C1 listConsumed 随名册落盘（${onDisk.listConsumed?.['troupe_a']?.join(',')}）`);
  const roster2 = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'admin', tuning, {});
  await roster2.loadAndLogin();
  const p5 = await roster2.lease(undefined, 'neutral', allUsed(roster2), simNow, () => 0);
  ok(p5 === null, 'C2 重建名册重读账本，抽干态保持（不重抽已消耗名字）');

  console.log('D. 回落开关（存盘现读即生效）');
  writeLists({ ...BASE_LISTS, useGrammarFallback: true });
  const p6 = await roster2.lease(undefined, 'neutral', allUsed(roster2), simNow, () => 0.3);
  const e6 = roster2.list().find((e) => e.userId === p6?.profile.userId);
  ok(p6 !== null && e6?.style !== 'list' && e6?.list === undefined, `D1 useGrammarFallback=true 时抽干回落身份语法（@${e6?.handle}，style=${e6?.style}）`);
  writeLists(BASE_LISTS); // 关回去

  console.log('E. mintWithSketch 合成素描');
  const e7 = await roster2.mintWithSketch('深夜にだけ現れるタイプ', 'ja', () => 0);
  ok(e7 !== null && e7.sketch === '嵐、夜組の役者。深夜にだけ現れるタイプ', `E1 模板句在前 + LLM 素描接在后（${e7?.sketch}）`);
  ok(e7?.list === 'yoru_troupe' && JSON.stringify(e7?.pro) === '["夜组"]', 'E2 名单身份与派系照常落位');

  console.log('F. 预铸');
  writeLists({
    lists: [
      ...BASE_LISTS.lists,
      {
        id: 'street_band',
        label: '街头乐队',
        factions: ['北团'],
        sketchTemplate: '{名字}，街头乐队成员',
        names: [
          { d: '米娅', a: 'mia' },
          { d: '诺亚', a: 'noa' },
          { d: '奥托', a: 'otto' },
          { d: '佩佩', a: 'pepe' },
        ],
      },
    ],
  });
  const r1 = await roster2.premint({ listId: 'street_band', count: 10 });
  ok(r1.ok && r1.created === 4 && r1.remaining === 0, `F1 预铸造到抽干为止（要 10 造出 ${r1.created}，剩 ${r1.remaining}）`);
  const band = roster2.list().filter((e) => e.list === 'street_band');
  ok(band.length === 4 && band.every((e) => e.sketch?.endsWith('街头乐队成员')), 'F2 预铸产物带模板素描入册');
  const r2 = await roster2.premint({ listId: 'street_band', count: 3 });
  ok(r2.ok && r2.created === 0 && r2.remaining === 0, 'F3 重复预铸 0 建（账本兜底幂等）');
  const r3 = await roster2.premint({ listId: 'no_such', count: 1 });
  ok(!r3.ok && !!r3.error, 'F4 查无名单报错');

  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\n${failed === 0 ? '✅' : '❌'} name-lists smoke: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

void run();
