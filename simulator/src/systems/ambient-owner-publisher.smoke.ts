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
import { TopicRegistry } from './sm/topic-registry.js';
import { AmbientRoster } from '../ambient/ambient-roster.js';
import { AmbientOwnerPublisher } from './ambient-owner-publisher.js';

/**
 * 氛围主人发布器冒烟（v2 主人执行，设计 m5-content-production.md §4；自带 fixture 现写现清）：
 *  A 主人执行——册内号名下条目由主人发出、sim 号名下不经此（FSM 自领）、发出即退役、级联入队、露脸记账；
 *  B 主人不可用换条目不换嘴——冷却/夜猫子白天/登录失败的主人被跳过，改发别人的条目；都不可用宁缺毋滥；
 *  C 错峰与封顶——同话题错峰未到不发、每 tick 全世界发布量封顶；
 *  D 话题退潮——不在注册表的话题名下条目就地作废。
 * 跑：npm run smoke:ownerpub -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

class FakeApi {
  posts: Array<{ token: string; text: string }> = [];
  failFor = new Set<string>();
  createPost(token: string, text: string): Promise<{ id: string }> {
    if (this.failFor.has(token)) return Promise.reject(new Error('boom'));
    this.posts.push({ token, text });
    return Promise.resolve({ id: `p${this.posts.length}` });
  }
  getActiveTopics(): Promise<{ topics: unknown[] }> {
    return Promise.resolve({ topics: [] });
  }
  adminLoginAs(_ak: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    if (userId === 63) return Promise.reject(new Error('login fail')); // 登录失败的号
    return Promise.resolve({ token: `amb:${userId}`, userId, handle: `h${userId}`, displayName: `d${userId}` });
  }
  adminCreateUser(): Promise<never> {
    return Promise.reject(new Error('本冒烟不该建号'));
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'ownerpub-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
function writeTopic(name: string, dossier: Record<string, unknown>): void {
  const dir = path.join(worldDir, 'topics', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'dossier.json'), JSON.stringify({ lifespan: 'evergreen', ...dossier }), 'utf-8');
}
writeTopic('出cos日常', { background: 'coser 圈日常', audience: ['coser'] });
writeTopic('通勤吐槽', { background: '早晚高峰', audience: ['上班族'] });
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  inventory: { ownerPublish: { enabled: true, topicGapSimMin: { min: 60, max: 60 }, maxPerTickPerWorld: 1 } },
  ambient: { reuseIntervalSimMin: 180, anchorReuseIntervalSimMin: 30 },
}), 'utf-8');
// 名册：60 正常 / 61 夜猫子 / 62 冷却中 / 63 登录失败。
const T0 = new Date(2026, 5, 1, 10, 0, 0).getTime(); // 本地上午 10 点
writeFileSync(path.join(worldDir, 'ambient-roster.json'), JSON.stringify({ entries: [
  { userId: '60', handle: 'day_walker', displayName: '日行者', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '61', handle: 'late_owl', displayName: '晚睡协会', language: 'zh', style: '中文梗名', activity: 'night', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '62', handle: 'cooling', displayName: '冷却中', language: 'zh', style: '中文梗名', usedCount: 2, lastUsedAtSim: T0 - 10 * 60_000, pro: [], anti: [], history: [] },
  { userId: '63', handle: 'no_login', displayName: '登录失败', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
] }), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);
const runtime = new WorldRuntime();
const MIN = 60_000;
const tickAt = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });

const registry = new EntityRegistry();
const simProfile: NpcProfile = {
  userId: 77, handle: 'sim_own', drivingMode: 'pure_sim', degradePolicy: 'degrade',
  alignment: { lawfulness: 0, morality: 0 }, interests: ['coser'], factions: ['coser'], chronotype: 'balanced',
};
const simEnt: Entity = registry.register({ userId: '77', displayName: 'sim_own', profile: simProfile }, tuning);
const entityMap = new Map<string, Entity>([['77', simEnt]]);

async function run(): Promise<void> {
  const api = new FakeApi();
  const topics = new TopicRegistry(dataDir, api as unknown as ApiClient, 'ak', tuning);
  await topics.refresh();
  const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, {});
  await roster.loadAndLogin();
  const pub = new AmbientOwnerPublisher(api as unknown as ApiClient, tuning, store, trace, runtime, entityMap, topics, roster);

  console.log('A. 主人执行');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'support', text: '日行者的帖', language: 'zh', ownerUserId: '60', ownerHandle: 'day_walker' },
    { kind: 'loose', lifespan: 'evergreen', topic: '通勤吐槽', shape: 'standalone', stance: 'neutral', text: 'sim 号自己的帖', language: 'zh', ownerUserId: '77', ownerHandle: 'sim_own' },
  ], T0);
  await pub.update([], tickAt(T0, 1));
  ok(api.posts.length === 1 && api.posts[0]!.token === 'amb:60' && api.posts[0]!.text === '日行者的帖', 'A1 册内主人发出自己名下的条目');
  ok(store.listUnpublishedOwnedStandalone().some((i) => i.ownerUserId === '77'), 'A2 sim 号名下条目不经此（留给 FSM 自领）');
  ok(store.listInventory({ topic: '出cos日常', includeRetired: true }).items[0]!.retired === true, 'A3 发出即退役（一次性）');
  ok(store.listDueCascadeReactions(T0 + 9999 * MIN, 50).length > 0, 'A4 发出后按档位排级联反应');
  const entry60 = roster.list().find((e) => e.userId === '60')!;
  ok(entry60.usedCount === 1 && entry60.history.length === 1, 'A5 露脸记账 + 发言摘录回写');

  console.log('B. 主人不可用换条目不换嘴');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '通勤吐槽', shape: 'standalone', stance: 'neutral', text: '夜猫子的帖', language: 'zh', ownerUserId: '61', ownerHandle: 'late_owl' },
    { kind: 'loose', lifespan: 'evergreen', topic: '通勤吐槽', shape: 'standalone', stance: 'neutral', text: '冷却中的帖', language: 'zh', ownerUserId: '62', ownerHandle: 'cooling' },
    { kind: 'loose', lifespan: 'evergreen', topic: '通勤吐槽', shape: 'standalone', stance: 'neutral', text: '登录失败的帖', language: 'zh', ownerUserId: '63', ownerHandle: 'no_login' },
  ], T0);
  await pub.update([], tickAt(T0 + 1 * MIN, 2));
  ok(api.posts.length === 1, 'B1 三个主人全不可用（白天夜猫/冷却/没登录）→ 宁缺毋滥不发');
  const bRemain = store.listInventory({ topic: '通勤吐槽', shape: 'standalone' }).items.filter((i) => ['61', '62', '63'].includes(i.ownerUserId ?? ''));
  ok(bRemain.length === 3, 'B2 条目不转让不作废（等主人可用）');
  // 冷却过后（+180min）：62 可用，发的是"冷却中的帖"——换条目不换嘴。
  const T1 = T0 + 200 * MIN;
  await pub.update([], tickAt(T1, 3));
  const second = api.posts[1];
  ok(api.posts.length === 2 && second!.token === 'amb:62' && second!.text === '冷却中的帖', 'B3 主人可用后发他自己的条目（不换嘴）');

  console.log('C. 错峰与封顶');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '通勤吐槽', shape: 'standalone', stance: 'neutral', text: '日行者的第二条', language: 'zh', ownerUserId: '60', ownerHandle: 'day_walker' },
  ], T1);
  await pub.update([], tickAt(T1 + 1 * MIN, 4));
  ok(api.posts.length === 2, 'C1 同话题错峰未到不发（topicGap 60min）');
  // 夜里 23 点：夜猫子在窗口内；两个话题都到点，但每 tick 封顶 1 条。
  const T2 = new Date(2026, 5, 1, 23, 0, 0).getTime();
  await pub.update([], tickAt(T2, 5));
  ok(api.posts.length === 3, `C2 每 tick 全世界封顶 1 条（发了 ${api.posts.length - 2} 条）`);
  await pub.update([], tickAt(T2 + 1 * MIN, 6));
  ok(api.posts.length === 3, 'C3 错峰刚重置，下一 tick 不连发');

  console.log('D. 话题退潮作废');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'topical', topic: '已退潮话题', shape: 'standalone', stance: 'neutral', text: '过气内容', language: 'zh', ownerUserId: '60', ownerHandle: 'day_walker', sourceTopicId: 9 },
  ], T2);
  await pub.update([], tickAt(T2 + 200 * MIN, 7));
  ok(store.listInventory({ topic: '已退潮话题' }).items.length === 0, 'D1 不在注册表的话题名下条目就地作废');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
