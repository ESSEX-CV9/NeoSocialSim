/**
 * 定时发布冒烟（server）：迁移 v19 + repo + service + 到点发布器，全用临时 sqlite + 假依赖，自带现写现清。
 * 运行：npm run smoke:scheduled -w @socialsim/server
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb, type WorldDb } from '../src/core/db/database.js';
import { migrate } from '../src/core/db/migrations.js';
import { ConflictError, NotFoundError, ValidationError } from '../src/core/errors/app-error.js';
import { scheduledPostsRepo, parseMediaIds } from '../src/modules/posts/scheduled-posts.repo.js';
import { ScheduledPostsService } from '../src/modules/posts/scheduled-posts.service.js';

let passed = 0;
let failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.log(`  FAIL ${msg}`); }
}
function throws(fn: () => unknown, ctor: new (...a: never[]) => Error, msg: string): void {
  try { fn(); ok(false, `${msg}（应抛未抛）`); }
  catch (e) { ok(e instanceof ctor, `${msg}（抛 ${(e as Error).constructor.name}）`); }
}

const dir = mkdtempSync(path.join(tmpdir(), 'sched-smoke-'));
const db = openDb(path.join(dir, 'world.db'));
db.pragma('foreign_keys = OFF'); // 只验定时帖逻辑，不建整套 users/posts
migrate(db);

// 假时钟：可推进的世界时间
let simNow = 1_000_000_000_000;
const clock = { now: () => simNow };
const worldId = 'w1';
let activeWorld = worldId;
const worldManager = {
  current: () => ({ db, clock, worldId }),
  activeWorldId: () => activeWorld,
} as unknown as ConstructorParameters<typeof ScheduledPostsService>[0];

// 假发帖服务：记录 create 调用，可被指使抛错
let createCalls: Array<{ authorId: number; input: unknown }> = [];
let nextPostId = 500;
let createBehavior: 'ok' | 'validation' | 'transient' = 'ok';
const postsService = {
  create: async (authorId: number, input: unknown) => {
    createCalls.push({ authorId, input });
    if (createBehavior === 'validation') throw new ValidationError('bad');
    if (createBehavior === 'transient') throw new Error('db busy');
    return { id: nextPostId++ };
  },
} as unknown as ConstructorParameters<typeof ScheduledPostsService>[1];

let attachableCalls = 0;
const mediaService = {
  validateAttachable: () => { attachableCalls++; },
} as unknown as ConstructorParameters<typeof ScheduledPostsService>[2];

const svc = new ScheduledPostsService(worldManager, postsService, mediaService);

function run(): void {
  // A) 迁移
  ok((db.pragma('user_version', { simple: true }) as number) >= 19, '迁移到 v19');
  const tbl = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_posts'`).get();
  ok(!!tbl, 'scheduled_posts 表已建');

  // B) repo 往返
  const id1 = scheduledPostsRepo.insert(db, { authorId: 7, content: 'hi', replyToId: null, quoteOfId: null, mediaIds: [3, 4], scheduledAt: simNow + 1000, createdAt: simNow });
  const row1 = scheduledPostsRepo.findById(db, id1)!;
  ok(row1.author_id === 7 && row1.status === 'pending', 'insert + findById（pending）');
  ok(JSON.stringify(parseMediaIds(row1.media_ids)) === '[3,4]', 'media_ids JSON 往返');
  ok(parseMediaIds('bad json') === undefined || parseMediaIds('bad json').length === 0, 'parseMediaIds 坏数据兜空');

  // C) listDue：只选 pending 且到点，早的在前
  scheduledPostsRepo.insert(db, { authorId: 7, content: 'later', replyToId: null, quoteOfId: null, mediaIds: [], scheduledAt: simNow + 10_000, createdAt: simNow });
  const dueNow = scheduledPostsRepo.listDue(db, simNow);
  ok(dueNow.length === 0, 'listDue：都没到点 → 空');
  const dueLater = scheduledPostsRepo.listDue(db, simNow + 2000);
  ok(dueLater.length === 1 && dueLater[0]!.id === id1, 'listDue：只选到点的那条');

  // D) update / delete（仅 pending）
  scheduledPostsRepo.update(db, id1, { content: 'edited', scheduledAt: simNow + 5000 });
  const edited = scheduledPostsRepo.findById(db, id1)!;
  ok(edited.content === 'edited' && edited.scheduled_at === simNow + 5000, 'update 改正文+时刻');

  // E) 状态流转
  scheduledPostsRepo.markPublished(db, id1, 999);
  ok(scheduledPostsRepo.findById(db, id1)!.status === 'published', 'markPublished');
  scheduledPostsRepo.update(db, id1, { content: 'nope' });
  ok(scheduledPostsRepo.findById(db, id1)!.content === 'edited', 'update 只作用于 pending（已发不改）');

  // F) service.create 校验
  throws(() => svc.create(1, { content: '', scheduledAt: simNow + 1000 }), ValidationError, 'create 空内容拒绝');
  throws(() => svc.create(1, { content: 'x', scheduledAt: simNow - 1 }), ValidationError, 'create 过去时间拒绝');
  throws(() => svc.create(1, { content: 'x'.repeat(281), scheduledAt: simNow + 1000 }), ValidationError, 'create 超 280 字拒绝');
  throws(() => svc.create(1, { content: 'x', scheduledAt: simNow + 1000, replyToId: 1, quoteOfId: 2 }), ValidationError, 'create 回复且引用拒绝');
  attachableCalls = 0;
  const v = svc.create(42, { content: 'timed', scheduledAt: simNow + 3600_000, mediaIds: [9] });
  ok(v.status === 'pending' && v.content === 'timed' && v.scheduledAt === simNow + 3600_000, 'create happy → pending 视图');
  ok(attachableCalls === 1, 'create 校验媒体可挂');

  // G) listMine 映射
  const mine = svc.listMine(42);
  ok(mine.length === 1 && mine[0]!.mediaIds.join() === '9', 'listMine 映射（含 mediaIds）');

  // H) update/cancel 守卫
  throws(() => svc.update(999, v.id, { content: 'x' }), NotFoundError, 'update 非本人 → NotFound');
  throws(() => svc.cancel(999, v.id), NotFoundError, 'cancel 非本人 → NotFound');
  const v2 = svc.create(42, { content: 'todelete', scheduledAt: simNow + 3600_000 });
  svc.cancel(42, v2.id);
  ok(svc.listMine(42, 'pending').length === 1, 'cancel 删除（本人待发帖 1 条剩）');

  // I) runDue：到点 → 走 create → markPublished
  createCalls = []; createBehavior = 'ok';
  simNow += 3600_000 + 1; // 推进世界时间越过 v 的定时点
  void svc.runDue();
  // runDue 是 async；同步续跑，等微任务
  return afterMicrotasks();
}

function afterMicrotasks(): void {
  setTimeout(() => {
    const timedCall = createCalls.find((c) => (c.input as { content: string }).content === 'timed');
    ok(!!timedCall && timedCall.authorId === 42, 'runDue 到点走 PostsService.create（作者对）');
    const input = (timedCall?.input ?? {}) as { content?: string; mediaIds?: number[] };
    ok(input.content === 'timed' && input.mediaIds?.join() === '9', 'runDue 传对内容与媒体');
    const published = svc.listMine(42, 'published');
    ok(published.length === 1 && published[0]!.publishedPostId !== null, 'runDue 成功 → published + 帖 id');

    // 永久性错误 → markFailed
    createBehavior = 'validation';
    const vf = svc.create(42, { content: 'willfail', scheduledAt: simNow + 100 });
    simNow += 200;
    void svc.runDue();
    setTimeout(() => {
      ok(scheduledPostsRepo.findById(db, vf.id)!.status === 'failed', 'runDue 永久错误 → markFailed（不重试）');

      // 瞬时错误 → 留 pending
      createBehavior = 'transient';
      const vt = svc.create(42, { content: 'retry', scheduledAt: simNow + 100 });
      simNow += 200;
      void svc.runDue();
      setTimeout(() => {
        ok(scheduledPostsRepo.findById(db, vt.id)!.status === 'pending', 'runDue 瞬时错误 → 留 pending 待重试');
        finish();
      }, 20);
    }, 20);
  }, 20);
}

function finish(): void {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

run();
