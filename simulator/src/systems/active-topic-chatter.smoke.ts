import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import { TopicRegistry } from './sm/topic-registry.js';
import type { Poster } from './sm/commit.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { InventoryContentSource } from '../content-source/inventory-content-source.js';
import { ActiveTopicChatter } from './active-topic-chatter.js';

/**
 * L5-5 活跃话题散装顶层帖发布器冒烟（纯本地，自带 fixture 现写现清）：
 *  A 活跃话题散装顶层帖由引擎推送式发出（状态机号优先）；
 *  B 错峰——同话题两条散装帖之间隔 topicGapSimMin，间隔内不再发；
 *  C 状态机号 per-话题 节流 + 补位——同号近期发过此话题则换别的够资格号（不让一个号狂发）；
 *  D 宁缺毋滥——够资格的状态机号都近期发过、氛围号又租不到 → 不发（不硬塞给一个号）；
 *  E 拉取路径排除活跃话题——InventoryContentSource 顶层帖只领长青、不碰活跃（活跃归推送）；
 *  F 拉取路径 per-账号-per-话题 节流——发过某长青话题后间隔内不再领同话题。
 * 跑：npm run smoke:chatter -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class FakeApi {
  posts: Array<{ token: string; text: string }> = [];
  private n = 700;
  createPost(token: string, text: string): Promise<{ id: string }> {
    this.posts.push({ token, text });
    return Promise.resolve({ id: `c${++this.n}` });
  }
  getActiveTopics(): Promise<{ topics: unknown[] }> {
    // 一个高热活跃话题（tags=受众词 coser）。
    return Promise.resolve({ topics: [{ id: 5, title: '约拍瓜', description: '约拍尾款撕逼', tags: ['coser'], heat: 0.85, stage: 'peak' }] });
  }
}

/** 可控假氛围号名册：lease 返回预设结果（测状态机号优先 / 宁缺毋滥）。 */
function fakeAmbient(leaseImpl: () => Promise<Poster | null>): AmbientRoster {
  return { lease: () => leaseImpl(), persist: () => {}, recordPublished: () => {}, getDefaultLanguage: () => 'zh' } as unknown as AmbientRoster;
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'chatter-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
writeFileSync(path.join(worldDir, 'evergreen-topics.json'), JSON.stringify({
  '出cos日常': { desc: 'coser 圈日常', audience: ['coser'], keywords: ['返图'] },
}), 'utf-8');
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  inventory: {
    checkIntervalRealMs: 0, reuseIntervalSimMin: 1, maxUses: 99,
    looseChatter: { enabled: true, minHeat: 0.5, topicGapSimMin: { min: 60, max: 60 }, accountTopicGapSimMin: 1440, maxPerTickPerWorld: 5 },
  },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);
const runtime = new WorldRuntime();
const rivals = DEFAULT_FACTION_RIVALS;
const registry = new EntityRegistry();

function mk(userId: number, handle: string, factions: string[]): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: 0, morality: 0 }, interests: factions, factions, chronotype: 'balanced',
  };
  const e = registry.register({ userId: String(userId), displayName: handle, profile }, tuning);
  e.auth = { token: `tok:${userId}`, expiresAt: Date.now() + 3600_000 };
  return e;
}
const otaku = mk(7001, 'otaku', ['coser']);   // 够资格（coser）
const otaku2 = mk(7002, 'otaku2', ['coser']); // 第二个够资格（coser）
const geek = mk(7003, 'geek', ['数码']);       // 不够资格（数码，与 coser 无交集）
const entityMap = new Map<string, Entity>([otaku, otaku2, geek].map((e) => [e.profile.userId, e]));

const MIN = 60_000;
const NOW = Date.parse('2026-07-06T12:00:00');
function tickAt(sim: number, n: number): TickContext { return { simTime: sim, tickNumber: n, deltaMs: 10_000 }; }

async function run(): Promise<void> {
  const api = new FakeApi();
  const topics = new TopicRegistry(dataDir, api as unknown as ApiClient, 'tok', tuning);
  await topics.refresh();
  ok(topics.get('约拍瓜')?.lifespan === 'topical' && (topics.get('约拍瓜')?.heat ?? 0) >= 0.5, 'setup 活跃话题「约拍瓜」入表（topical/高热）');
  // 库存：活跃话题多条散装顶层帖 + 长青话题散装帖。
  store.insertInventoryItems([
    ...Array.from({ length: 8 }, (_, i) => ({ kind: 'loose' as const, lifespan: 'topical' as const, topic: '约拍瓜', shape: 'standalone' as const, stance: 'neutral' as const, text: `约拍瓜散装帖 ${i}`, language: 'zh' })),
    ...Array.from({ length: 4 }, (_, i) => ({ kind: 'loose' as const, lifespan: 'evergreen' as const, topic: '出cos日常', shape: 'standalone' as const, stance: 'support' as const, text: `出cos日常帖 ${i}`, language: 'zh' })),
  ], NOW);

  console.log('A/C. 推送发出 + 状态机号优先 + per-话题节流不让同号狂发');
  let ambientCalls = 0;
  const ch = new ActiveTopicChatter(api as unknown as ApiClient, tuning, store, trace, runtime, entityMap, rivals, topics, fakeAmbient(async () => { ambientCalls++; return null; }), 'zh');
  await ch.update([], tickAt(NOW, 1));
  ok(api.posts.length === 1, `A1 活跃话题散装帖发出 1 条（推送式，${api.posts.length}）`);
  const author1 = api.posts[0]?.token;
  ok(author1 === 'tok:7001' || author1 === 'tok:7002', 'A2 由够资格的状态机号发出（otaku/otaku2 之一）');
  ok(ambientCalls === 0, 'A3 状态机号够用时不叫氛围号补位');

  console.log('B. 错峰：间隔内同话题不再发');
  await ch.update([], tickAt(NOW + 30 * MIN, 2)); // 错峰 60min 未到
  ok(api.posts.length === 1, 'B1 错峰未到（30<60min）→ 不再发');
  await ch.update([], tickAt(NOW + 61 * MIN, 3)); // 错峰过
  ok(api.posts.length === 2, 'B2 错峰过（61>60min）→ 发第二条');
  const author2 = api.posts[1]?.token;
  ok(author2 !== author1, 'C1 第二条换了个号（per-话题节流：同号近期发过此话题不复用，不让一个号狂发）');

  console.log('D. 宁缺毋滥：够资格号都近期发过 + 氛围号租不到 → 不发');
  // 两个够资格号(otaku/otaku2)都已在近期发过约拍瓜；第三次错峰到，唯一出路是氛围号，但 lease 返回 null。
  await ch.update([], tickAt(NOW + 122 * MIN, 4));
  ok(api.posts.length === 2, 'D1 无合适账号（够资格号都近期发过、氛围号租不到）→ 宁缺毋滥不发');
  ok(ambientCalls > 0, 'D2 状态机号不够时确实尝试了氛围号补位（只是这次租不到）');

  console.log('E/F. 拉取路径：排除活跃话题 + per-账号-per-话题节流');
  const inv = new InventoryContentSource(store, topics);
  const ictx = { tuning, store, rivals, topics, simNow: NOW + 200 * MIN, worldLanguage: 'zh', log: () => {} } as unknown as EngineCtx;
  // otaku 拉取顶层帖：候选只应有长青「出cos日常」，绝不领活跃「约拍瓜」（活跃归推送）。
  const seen = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const rc = await inv.render({ entity: otaku, shape: 'standalone' }, { ...ictx, simNow: NOW + (200 + i * 2000) * MIN } as EngineCtx, mulberry32(i + 1));
    if (rc?.scene) seen.add(rc.scene);
  }
  ok(seen.has('出cos日常') && !seen.has('约拍瓜'), `E1 拉取路径只领长青话题、排除活跃话题（领到=${[...seen].join('/')}）`);
  // per-账号-per-话题节流：刚领过「出cos日常」，1440min 内不能再领同话题。
  const r1 = await inv.render({ entity: otaku2, shape: 'standalone' }, { ...ictx, simNow: NOW + 300 * MIN } as EngineCtx, mulberry32(50));
  ok(r1?.scene === '出cos日常', 'F1 otaku2 首次领到长青话题');
  const r2 = await inv.render({ entity: otaku2, shape: 'standalone' }, { ...ictx, simNow: NOW + 300 * MIN + 60 * MIN } as EngineCtx, mulberry32(51));
  ok(r2 === null, 'F2 同号同话题 1440min 内被节流（无其它够资格话题）→ 不再领');
  const r3 = await inv.render({ entity: otaku2, shape: 'standalone' }, { ...ictx, simNow: NOW + 300 * MIN + 1441 * MIN } as EngineCtx, mulberry32(52));
  ok(r3?.scene === '出cos日常', 'F3 节流窗口过后可再领同话题');

  console.log('G. 手动复活退役库存（编辑器「强制再次使用」）');
  store.insertInventoryItems([{ kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'neutral', text: 'REVIVE_TEST', language: 'zh' }], NOW);
  const revItem = store.listInventory({ topic: '出cos日常', shape: 'reply', includeRetired: true }).items.find((i) => i.text === 'REVIVE_TEST')!;
  store.markInventoryUse(revItem.id, NOW, 1); // maxUses=1 → 立即退役
  const retired = store.listInventory({ includeRetired: true }).items.find((i) => i.id === revItem.id)!;
  ok(retired.retired === true && retired.usedCount >= 1, 'G1 取用到上限即退役');
  const revivedOk = store.reviveInventory(revItem.id);
  const revived = store.listInventory({ includeRetired: true }).items.find((i) => i.id === revItem.id)!;
  ok(revivedOk && revived.retired !== true && revived.usedCount === 0, 'G2 复活：退役→在役 + 复用闸清零（强制再次使用）');
  ok(store.reviveInventory(999999) === false, 'G3 不存在的条目复活返回 false');

  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  if (failed) process.exit(1);
}

run().catch((e) => { console.error(e); process.exit(1); });
