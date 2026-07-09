import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { ScheduledPost } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import type { TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { ScheduledPublisher } from './scheduled-publisher.js';

/**
 * 排程帖发布器冒烟（时间轴排未来帖，设计 m5-editor-design.md §4；自带 fixture 现写现清）：
 *  A 到点发布——atSim ≤ now 的发出、atSim > now 的不发；createdAt 用排定时刻（准点）；handle→id 解析；reply/quote 透传。
 *  B 防重——同一条不因多 tick 重发；已发账本记 scheduled_published。
 *  C 重启安全——新发布器实例 + 同 store，不重发。
 *  D 账号不存在——作废该条（记账本防重试），不调 adminCreatePost。
 *  E 发布失败——不记账本、下个 tick 重试并成功。
 * 跑：npm run smoke:scheduled -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

interface AdminBody { authorId: string; content: string; createdAt?: number; replyToId?: string; quoteOfId?: string }
class FakeApi {
  posts: Array<{ id: string; body: AdminBody }> = [];
  known = new Map<string, number>([['alice', 10], ['bob', 20]]); // handle → id；其余不存在
  failCreateOnce = false;
  getUserByHandle(handle: string): Promise<{ user?: { id: number } }> {
    const id = this.known.get(handle);
    return Promise.resolve(id === undefined ? {} : { user: { id } });
  }
  adminCreatePost(_token: string, body: AdminBody): Promise<{ id: string }> {
    if (this.failCreateOnce) { this.failCreateOnce = false; return Promise.reject(new Error('boom')); }
    const id = `p${this.posts.length + 1}`;
    this.posts.push({ id, body });
    return Promise.resolve({ id });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'scheduled-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({}), 'utf-8');

const MIN = 60_000;
const T0 = new Date(2026, 5, 1, 12, 0, 0).getTime();
function writeScheduled(posts: ScheduledPost[]): void {
  writeFileSync(path.join(worldDir, 'scheduled-posts.json'), JSON.stringify({ posts }, null, 2), 'utf-8');
}
const tickAt = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);

async function run(): Promise<void> {
  const api = new FakeApi();
  const pub = new ScheduledPublisher(api as unknown as ApiClient, 'ak', dataDir, tuning, store, trace);

  console.log('A. 到点发布');
  writeScheduled([
    { id: 's1', authorHandle: 'alice', content: '过去的帖', atSim: T0 - 5 * MIN },
    { id: 's2', authorHandle: 'bob', content: '未来的帖', atSim: T0 + 60 * MIN },
    { id: 's3', authorHandle: 'alice', content: '回复某帖', atSim: T0 - 1 * MIN, replyToId: 999 },
  ]);
  await pub.update([], tickAt(T0, 1));
  ok(api.posts.length === 2, `A1 到点两条发出、未来一条不发（发了 ${api.posts.length}）`);
  const s1 = api.posts.find((p) => p.body.content === '过去的帖');
  ok(!!s1 && s1.body.authorId === '10', 'A2 handle→id 解析（alice=10）');
  ok(!!s1 && s1.body.createdAt === T0 - 5 * MIN, 'A3 createdAt 用排定时刻（准点，非现在）');
  const s3 = api.posts.find((p) => p.body.content === '回复某帖');
  ok(!!s3 && s3.body.replyToId === '999', 'A4 replyToId 透传');
  ok(store.publishedScheduledIds().has('s1') && !store.publishedScheduledIds().has('s2'), 'A5 已发记账本、未来的不记');

  console.log('B. 防重');
  await pub.update([], tickAt(T0 + 1 * MIN, 2));
  ok(api.posts.length === 2, 'B1 同两条不因下个 tick 重发');
  // s2 到点了应发。
  await pub.update([], tickAt(T0 + 61 * MIN, 3));
  ok(api.posts.length === 3 && api.posts[2]!.body.content === '未来的帖', 'B2 未来那条到点后发出');
  await pub.update([], tickAt(T0 + 62 * MIN, 4));
  ok(api.posts.length === 3, 'B3 三条全发完后不再重发');

  console.log('C. 重启安全');
  const pub2 = new ScheduledPublisher(api as unknown as ApiClient, 'ak', dataDir, tuning, store, trace);
  await pub2.update([], tickAt(T0 + 100 * MIN, 5));
  ok(api.posts.length === 3, 'C1 新发布器实例 + 同 store 不重发（账本持久）');

  console.log('D. 账号不存在作废');
  writeScheduled([
    { id: 's1', authorHandle: 'alice', content: '过去的帖', atSim: T0 - 5 * MIN },
    { id: 'sx', authorHandle: 'ghost', content: '幽灵的帖', atSim: T0 - 5 * MIN },
  ]);
  const before = api.posts.length;
  await pub.update([], tickAt(T0 + 101 * MIN, 6));
  ok(api.posts.length === before, 'D1 不存在的账号不调 adminCreatePost');
  ok(store.publishedScheduledIds().has('sx'), 'D2 作废条目记进账本（防每 tick 重试）');

  console.log('E. 发布失败重试');
  const api2 = new FakeApi();
  api2.failCreateOnce = true;
  const store2 = new NpcStateStore(dataDir, tuning);
  store2.setWorld(WORLD + '-e');
  const pubE = new ScheduledPublisher(api2 as unknown as ApiClient, 'ak', dataDir, tuning, store2, trace);
  // 复用同 world 的文件即可（tuning.worldId=WORLD），但账本用另一 world db 起干净——
  // 直接换一个 store 世界会读不到文件（filePath 用 tuning.worldId）。故此处仍用 WORLD 文件、store2 记账。
  writeScheduled([{ id: 'sf', authorHandle: 'alice', content: '会先失败再成功', atSim: T0 - 5 * MIN }]);
  await pubE.update([], tickAt(T0 + 200 * MIN, 7));
  ok(api2.posts.length === 0 && !store2.publishedScheduledIds().has('sf'), 'E1 失败不记账本');
  await pubE.update([], tickAt(T0 + 201 * MIN, 8));
  ok(api2.posts.length === 1 && store2.publishedScheduledIds().has('sf'), 'E2 下个 tick 重试成功并记账');
  store2.close();
  rmSync(path.join(dataDir, 'worlds', WORLD + '-e'), { recursive: true, force: true });

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
