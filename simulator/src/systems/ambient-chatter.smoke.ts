import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { LoadedPools } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import type { TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { AmbientRoster } from '../ambient/ambient-roster.js';
import { AmbientChatter } from './ambient-chatter.js';

/**
 * 氛围号一般顶层水贴冒烟（清单 #13；自带 fixture 现写现清）：
 *  A 默认关——rate=0（全局缺省）一条不发；
 *  B 池子 opt-in——rate 开着但世界没有 allowedModes 含 'ambient' 的顶层帖池，一条不发；
 *  C 发出——rate=1 时可用氛围号发出模板水贴（source='pool' 落 sim_post_meta、级联入队、
 *    露脸记账+发言摘录）；夜猫子白天不发、冷却中不发、登录失败不发；
 *  D 冷却闭环——发过的号进人口册冷却，下一 tick 不连发。
 * 跑：npm run smoke:chatter -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

class FakeApi {
  posts: Array<{ token: string; text: string }> = [];
  createPost(token: string, text: string): Promise<{ id: string }> {
    this.posts.push({ token, text });
    return Promise.resolve({ id: `p${this.posts.length}` });
  }
  adminLoginAs(_ak: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    if (userId === 63) return Promise.reject(new Error('login fail'));
    return Promise.resolve({ token: `amb:${userId}`, userId, handle: `h${userId}`, displayName: `d${userId}` });
  }
  adminCreateUser(): Promise<never> {
    return Promise.reject(new Error('本冒烟不该建号'));
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'chatter-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
// 名册：60 正常 / 61 夜猫子 / 62 冷却中 / 63 登录失败。
const T0 = new Date(2026, 5, 1, 10, 0, 0).getTime(); // 本地上午 10 点
writeFileSync(path.join(worldDir, 'ambient-roster.json'), JSON.stringify({ entries: [
  { userId: '60', handle: 'day_walker', displayName: '日行者', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '61', handle: 'late_owl', displayName: '晚睡协会', language: 'zh', style: '中文梗名', activity: 'night', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '62', handle: 'cooling', displayName: '冷却中', language: 'zh', style: '中文梗名', usedCount: 2, lastUsedAtSim: T0 - 10 * 60_000, pro: [], anti: [], history: [] },
  { userId: '63', handle: 'no_login', displayName: '登录失败', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
] }), 'utf-8');

const AMBIENT_POOLS: LoadedPools = {
  components: { 开场: [{ text: '今天' }], 正文: [{ text: '也好想摆烂' }] },
  grammars: { 水贴: { slots: [{ components: ['开场'] }, { components: ['正文'] }] } },
  pools: [
    { id: 'ambient-daily', dimensions: { 形态: 'standalone', 模式: '日常' }, grammars: [{ ref: '水贴' }], allowedModes: ['ambient'] },
    { id: 'sim-only', dimensions: { 形态: 'standalone' }, grammars: [{ ref: '水贴' }], allowedModes: ['pure_sim'] },
  ],
};
const SIM_ONLY_POOLS: LoadedPools = { ...AMBIENT_POOLS, pools: AMBIENT_POOLS.pools.filter((p) => p.id === 'sim-only') };

const MIN = 60_000;
const tickAt = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });

function loadTuning(rate: number): TuningService {
  writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
    ambient: { topLevelPostsPerTickPerAccount: rate },
  }), 'utf-8');
  const t = new TuningService(dataDir);
  t.load(WORLD);
  return t;
}

async function run(): Promise<void> {
  console.log('A. 默认关（rate=0）');
  {
    const tuning = loadTuning(0);
    const api = new FakeApi();
    const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, {});
    await roster.loadAndLogin();
    const store = new NpcStateStore(dataDir, tuning);
    store.setWorld(WORLD);
    const trace = new TraceSink(dataDir);
    trace.setWorld(WORLD);
    const chatter = new AmbientChatter(api as unknown as ApiClient, tuning, store, trace, new WorldRuntime(), () => AMBIENT_POOLS, roster);
    await chatter.update([], tickAt(T0, 1));
    ok(api.posts.length === 0, 'A1 rate=0 一条不发（全局缺省即关）');
    store.close(); trace.close();
  }

  console.log('B. 池子 opt-in');
  {
    const tuning = loadTuning(1);
    const api = new FakeApi();
    const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, {});
    await roster.loadAndLogin();
    const store = new NpcStateStore(dataDir, tuning);
    store.setWorld(WORLD);
    const trace = new TraceSink(dataDir);
    trace.setWorld(WORLD);
    const chatter = new AmbientChatter(api as unknown as ApiClient, tuning, store, trace, new WorldRuntime(), () => SIM_ONLY_POOLS, roster);
    await chatter.update([], tickAt(T0, 1));
    ok(api.posts.length === 0, 'B1 世界无 allowedModes 含 ambient 的池 → 一条不发');
    store.close(); trace.close();
  }

  console.log('C. 发出（rate=1）');
  {
    const tuning = loadTuning(1);
    const api = new FakeApi();
    const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, {});
    await roster.loadAndLogin();
    const store = new NpcStateStore(dataDir, tuning);
    store.setWorld(WORLD);
    const trace = new TraceSink(dataDir);
    trace.setWorld(WORLD);
    const chatter = new AmbientChatter(api as unknown as ApiClient, tuning, store, trace, new WorldRuntime(), () => AMBIENT_POOLS, roster);
    await chatter.update([], tickAt(T0, 1));
    ok(api.posts.length === 1 && api.posts[0]!.token === 'amb:60', `C1 白天只有日行者可用，发出 1 条（${api.posts.length} 条）`);
    ok(api.posts[0]!.text === '今天 也好想摆烂' || api.posts[0]!.text.includes('摆烂'), `C2 正文来自模板组装（「${api.posts[0]!.text}」）`);
    const meta = store.getPostMeta('p1');
    ok(meta?.source === 'pool' && meta?.attentionTier === 'low', 'C3 source=pool + 低档判档落 sim_post_meta');
    const e60 = roster.list().find((e) => e.userId === '60')!;
    ok(e60.usedCount === 1 && e60.history.length === 1, 'C5 露脸记账 + 发言摘录回写');

    console.log('D. 冷却闭环');
    await chatter.update([], tickAt(T0 + 1 * MIN, 2));
    ok(api.posts.length === 1, 'D1 发过的号进人口册冷却，下一 tick 不连发');
    // 冷却过后（180 模拟分钟）再掷：日行者恢复 + 原"冷却中"号也出了冷却 → 各发一条。
    await chatter.update([], tickAt(T0 + 200 * MIN, 3));
    ok(api.posts.length === 3, `D2 冷却过后恢复产出（共 ${api.posts.length} 条）`);
    store.close(); trace.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
