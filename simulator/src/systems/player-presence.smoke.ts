import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import { readPlayerProfile, listPlayerProfiles, dossierFor } from '../state/player-profile.js';
import { seedInitialRelations } from './sm/follow.js';

/**
 * 真人玩家在场·档案与关系冒烟（切片 A，纯本地 fixture 现写现清，零 LLM）：
 *  A 档案读取（解析/坏文件容错/层级/列全/dossierFor 装配）；
 *  B 初始关系播种（handle 解析/只补不删/夹取/查无此人跳过）。
 * 跑：npm run smoke:presence -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'presence-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });

function writePlayer(handle: string, body: string): void {
  const dir = path.join(worldDir, 'players', handle);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'profile.yaml'), body, 'utf-8');
}

/** 最小 Entity：只用到 profile + relationships（seedInitialRelations 读它们）。 */
function ent(userId: string, handle: string, initialRelations?: Array<{ handle: string; affinity: number; salience: number }>): Entity {
  return {
    profile: { userId, handle, ...(initialRelations ? { initialRelations } : {}) },
    relationships: new Map(),
  } as unknown as Entity;
}

async function run(): Promise<void> {
  console.log('A. 档案读取');
  writePlayer('realwu', [
    'name: 老吴',
    'persona: |',
    '  器材摄影师，接约拍。',
    'facts:',
    '  - text: 圈内小有名气',
    '    visibility: common',
    '  - text: 三年前和 aeri 合作过',
    '    visibility: insider',
    '  - text: 同人画手转行',
    '    visibility: private',
    '  - text: 缺层级的坏条目',
    '    visibility: bogus',
  ].join('\n'));
  const p = readPlayerProfile(dataDir, WORLD, 'realwu');
  ok(p?.name === '老吴' && p.persona?.includes('器材摄影师') === true, 'A1 name/persona 解析');
  ok((p?.facts ?? []).length === 3, 'A2 非法层级条目被丢弃（4→3）');
  ok(p?.facts?.[1]?.visibility === 'insider', 'A3 层级读出');
  ok(readPlayerProfile(dataDir, WORLD, '@RealWu') !== null, 'A4 handle 归一化（@/大小写）命中同一档');
  ok(readPlayerProfile(dataDir, WORLD, 'nobody') === null, 'A5 无档返回 null');

  writePlayer('broken', ': : not yaml : :\n  - [');
  ok(readPlayerProfile(dataDir, WORLD, 'broken') === null, 'A6 坏文件容错为 null（不炸）');

  const list = listPlayerProfiles(dataDir, WORLD);
  ok(list.length === 1 && list[0]!.handle === 'realwu', 'A7 列全体档案（坏档不入列）');

  const d = dossierFor(dataDir, WORLD, 'realwu', '账号昵称');
  ok(d?.name === '老吴' && d.handle === 'realwu' && (d.facts ?? []).length === 3, 'A8 dossierFor 装配（档案 name 优先）');
  ok(dossierFor(dataDir, WORLD, 'ghost', 'X') === undefined, 'A9 无档 dossierFor 返回 undefined');

  console.log('B. 初始关系播种');
  const api = {
    getUserByHandle: (h: string) =>
      h.toLowerCase() === 'realwu' ? Promise.resolve({ user: { id: 7001 } }) : Promise.reject(new Error('404')),
  } as unknown as ApiClient;

  // e1 声明认识 realwu（真人，靠 API 解析）+ npcB（本地实体）+ ghost（查无此人）
  const e1 = ent('100', 'aeri', [
    { handle: 'realwu', affinity: 40, salience: 0.7 },
    { handle: '@npcB', affinity: 15, salience: 0.3 },
    { handle: 'ghost', affinity: 50, salience: 0.9 },
  ]);
  const e2 = ent('200', 'npcB');
  // 预置一条已有关系（跑出来的）：seed 不该覆盖它
  e1.relationships.set('7001', { affinity: -20, salience: 0.1, lastInteractedAt: 123 });

  const seeded = await seedInitialRelations({ api, entities: [e1, e2], ambient: [], simNow: 999 });
  ok(seeded === 1, 'B1 只播了 npcB 一条（realwu 已有边不覆盖、ghost 查无此人跳过）');
  ok(e1.relationships.get('7001')?.affinity === -20, 'B2 已有关系边不被初始声明覆盖');
  ok(e1.relationships.get('200')?.affinity === 15 && e1.relationships.get('200')?.salience === 0.3, 'B3 本地实体 handle 解析并播种');

  // 夹取：超范围的值被夹进合法区间
  const e3 = ent('300', 'clampy', [{ handle: 'npcB', affinity: 999, salience: 5 }]);
  await seedInitialRelations({ api, entities: [e3, e2], ambient: [], simNow: 999 });
  ok(e3.relationships.get('200')?.affinity === 100 && e3.relationships.get('200')?.salience === 1, 'B4 好感/熟悉度夹进 [-100,100]/[0,1]');

  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:presence ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); rmSync(worldDir, { recursive: true, force: true }); process.exit(1); });
