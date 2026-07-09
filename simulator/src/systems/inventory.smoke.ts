import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { AmbientEntry } from '../ambient/types.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { ContentBlock, LLMProvider, LLMResponse, ToolDefinition } from '../llm/types.js';
import { buildBatchSystem, buildBatchUserMessage, parseLooseItems, parsePackage, parseSketches } from '../agents/batch.js';
import { languageEnName } from '../prompt/content-language.js';
import { buildCast, isActiveAt, renderSimSketch, type CastMember } from './sm/cast.js';
import type { TopicInfo } from './sm/topic-registry.js';
import { InventoryRefill } from './inventory-refill.js';

/**
 * 库存生产冒烟（v2 有主生成，设计 m5-content-production.md §3 + m5-ambient-population.md；自带 fixture 现写现清）：
 *  A 松散批产出闭集与说话人——名单外的嘴/立场越门/造新人缺素描/非法立场/空文 全部丢弃，@ 前缀归一化；
 *  B 打包树——parent 索引成楼中楼、各楼绑说话人、当事人现造（newPersona）、同人多楼合法、根无主整包无效；
 *  C 说话人名单组装——sim 号优先、受众缺省=空名单、立场门（pro/anti→fan/rival）、活跃档时段过滤、素描懒补标记；
 *  D 库存表 v9——归属列入库/读回、语言门、话题退潮作废；
 *  E 水位补水端到端——名单进提示词、产出带归属入库、新素描实体化、懒补回灌、受众缺省不产、满水位不再补；
 *  F 调度器软过期按优先级；
 *  G 补货审计带内容全文与归属。
 * 跑：npm run smoke:inventory -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

// —— 名单 fixture（A/B 直接喂解析器；E 由 buildCast 真组）——
const CAST: CastMember[] = [
  { userId: '77', handle: 'otaku_fan', displayName: '阿宅', sketch: 'coser圈的普通用户', history: [], stances: ['support', 'earnest', 'neutral'], source: 'sim', needsSketch: false },
  { userId: '55', handle: 'zhaoqi07', displayName: '半岛旧梦', history: ['上次买假发被坑了'], stances: ['attack', 'mock', 'support', 'earnest', 'neutral'], source: 'ambient', needsSketch: true },
  { userId: '56', handle: 'harbor_news', displayName: '港区晚报', sketch: '本地新闻号，通报体', history: [], stances: ['attack', 'mock', 'support', 'earnest', 'neutral'], source: 'ambient', needsSketch: false },
];

/** 按请求带的工具选剧本：submit_inventory → 松散批（含坏条目）；submit_package → 打包树（含坏条目与同人多楼）。 */
class ScriptedProvider implements LLMProvider {
  calls: string[] = [];
  chat(req: { tools?: ToolDefinition[] }): Promise<LLMResponse> {
    const tool = req.tools?.[0]?.name ?? '';
    this.calls.push(tool);
    let blocks: ContentBlock[];
    if (tool === 'submit_inventory') {
      blocks = [{
        type: 'tool_use', id: 't1', name: 'submit_inventory',
        input: {
          items: [
            { text: '出了出了，这套终于出了', stance: 'support', speaker: '@otaku_fan', genre: '安利' },
            { text: '路过看看热闹', stance: 'neutral', speaker: 'zhaoqi07' },
            { text: '刚入坑就赶上这事', stance: 'earnest', speaker: 'new', newSketch: '刚入坑的高中生，什么都想问' },
            { text: '越立场门的一条', stance: 'attack', speaker: 'otaku_fan' },
            { text: '名单外的嘴', stance: 'neutral', speaker: 'ghost_who' },
            { text: '造新人但没素描', stance: 'neutral', speaker: 'new' },
            { text: '立场非法', stance: '狂热', speaker: 'zhaoqi07' },
            { text: '   ', stance: 'neutral', speaker: 'zhaoqi07' },
          ],
          sketches: [
            { speaker: 'zhaoqi07', sketch: '大学生cos新人，穷但热情' },
            { speaker: 'harbor_news', sketch: '不该覆盖已有素描' },
          ],
        },
      } as ContentBlock];
    } else {
      blocks = [{
        type: 'tool_use', id: 't2', name: 'submit_package',
        input: {
          post: '接单十年第一次公开挂人，长文说清楚', postStance: 'earnest',
          postSpeaker: 'new', postNewSketch: '被欠尾款的约拍摄影师本人',
          replies: [
            { text: '支持摄影师，证据放出来', stance: 'support', speaker: 'zhaoqi07' },
            { text: '楼上别急，听听另一边', stance: 'earnest', speaker: 'otaku_fan', parent: 0 },
            { text: '我再补一句，时间线在这', stance: 'earnest', speaker: 'zhaoqi07' },
            { text: '名单外路人', stance: 'neutral', speaker: 'nobody' },
          ],
        },
      } as ContentBlock];
    }
    return Promise.resolve({ content: blocks, stopReason: 'tool_use', usage });
  }
}

class FakeApi {
  getActiveTopics(): Promise<{ topics: unknown[] }> {
    return Promise.resolve({ topics: [{ id: 7, title: '新展宣布', description: '本地漫展官宣了阵容，圈内炸锅', tags: ['coser'], heat: 0.8 }] });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'inventory-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
function writeTopic(name: string, dossier: Record<string, unknown>): void {
  const dir = path.join(worldDir, 'topics', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'dossier.json'), JSON.stringify({ lifespan: 'evergreen', ...dossier }), 'utf-8');
}
writeTopic('出cos日常', { background: '出cos的日常分享与吐槽', audience: ['coser'], keywords: ['出cos'] });
writeTopic('无受众话题', { background: '作者没写受众——谁都不能领，不该产' });
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  // 水位 1：一批产出即满，供 E 断言"满水位不再补"；castSize 4 容纳 sim+册内。
  inventory: { checkIntervalRealMs: 0, watermark: { standalone: 1 }, batchSize: { posts: 3 }, packageReplies: [2, 3], castSize: 4 },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);

// 模拟时刻取本地上午 10 点（活跃档窗口断言要看小时）。
const SIM_10AM = new Date(2026, 5, 1, 10, 0, 0).getTime();
const SIM_2AM = new Date(2026, 5, 1, 2, 0, 0).getTime();

/** sim 实体 fixture（buildCast 只碰 profile/auth）。 */
function simEntity(): Entity {
  return {
    profile: {
      userId: '77', handle: 'otaku_fan', displayName: '阿宅', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 0, morality: 0 }, persona: {}, archetype: 'regular',
      interests: ['出cos'], factions: ['coser'], stances: {},
    },
    auth: { token: 'tok' },
  } as unknown as Entity;
}

/** 人口册桩：listForCast/findByHandle/backfillSketch/mintWithSketch/persist。 */
function fakeRoster(entries: AmbientEntry[]) {
  const backfills: Array<{ handle: string; sketch: string }> = [];
  let minted = 0;
  return {
    backfills,
    mintedCount: () => minted,
    stub: {
      listForCast: (_lang: string, _simNow: number, limit: number) => entries.slice(0, limit),
      findByHandle: (h: string) => entries.find((e) => e.handle === h),
      backfillSketch: (handle: string, sketch: string) => backfills.push({ handle, sketch }),
      mintWithSketch: async (sketch: string, language: string | undefined) => {
        minted++;
        const entry: AmbientEntry = {
          userId: `99${minted}`, handle: `fresh_face_${minted}`, displayName: `新面孔${minted}`,
          language: language ?? 'zh', style: '中文梗名', sketch, usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [],
        };
        entries.push(entry);
        return entry;
      },
      persist: () => {},
      getDefaultLanguage: () => 'zh',
    } as unknown as AmbientRoster,
  };
}

const AMB_ENTRIES: AmbientEntry[] = [
  { userId: '55', handle: 'zhaoqi07', displayName: '半岛旧梦', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: ['上次买假发被坑了'] },
  { userId: '56', handle: 'harbor_news', displayName: '港区晚报', language: 'zh', style: 'anchor', sketch: '本地新闻号，通报体', anchor: true, usedCount: 3, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '57', handle: 'late_owl', displayName: '晚睡协会', language: 'zh', style: '中文梗名', sketch: '夜猫子', activity: 'night', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
  { userId: '58', handle: 'anti_cos', displayName: '看乐子的', language: 'zh', style: '中文梗名', sketch: '专踩这圈', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: ['coser'], history: [] },
];

async function run(): Promise<void> {
  console.log('A. 松散批：闭集 + 说话人 + 立场门');
  const provider = new ScriptedProvider();
  const looseBlocks = (await provider.chat({ tools: [{ name: 'submit_inventory' } as ToolDefinition] })).content;
  const loose = parseLooseItems(looseBlocks, CAST);
  ok(loose.length === 3, `A1 八条剧本只留三条合法（${loose.length}）`);
  ok(loose[0]?.speaker === 'otaku_fan', 'A2 @ 前缀归一化为名单原样 handle');
  ok(!loose.some((i) => i.stance === 'attack'), 'A3 立场越门丢弃（fan 号不发 attack）');
  ok(loose.some((i) => i.newSketch === '刚入坑的高中生，什么都想问' && !i.speaker), 'A4 造新人条目带素描保留');
  const sketches = parseSketches(looseBlocks, CAST);
  ok(sketches.length === 1 && sketches[0]!.speaker === 'zhaoqi07', 'A5 懒补素描只认名单里确实没素描的成员');

  console.log('B. 打包树：楼层 + 说话人 + 当事人现造');
  const pkgBlocks = (await provider.chat({ tools: [{ name: 'submit_package' } as ToolDefinition] })).content;
  const pkg = parsePackage(pkgBlocks, CAST)!;
  ok(!!pkg && pkg.newPersona?.sketch === '被欠尾款的约拍摄影师本人' && !pkg.speaker, 'B1 根帖当事人现造（newPersona）');
  ok(pkg.replies?.length === 2 && pkg.replies[0]!.speaker === 'zhaoqi07', 'B2 各楼绑说话人、名单外的楼丢弃');
  ok(pkg.replies?.[0]?.replies?.[0]?.speaker === 'otaku_fan', 'B3 parent 索引成楼中楼');
  ok(pkg.replies?.[1]?.speaker === 'zhaoqi07', 'B4 同人多楼合法（戏把他拉回来）');
  const badRoot = parsePackage([{ type: 'tool_use', id: 'x', name: 'submit_package', input: { post: '无主帖', postStance: 'earnest', postSpeaker: 'ghost', replies: [] } } as ContentBlock], CAST);
  ok(badRoot === null, 'B5 根帖说话人不合法 = 整包无效（热帖必须有主）');

  console.log('C. 说话人名单组装（buildCast）');
  const topic: TopicInfo = { name: '出cos日常', audience: ['coser'], keywords: [], lifespan: 'evergreen', heat: 0.5 };
  const roster1 = fakeRoster([...AMB_ENTRIES.map((e) => ({ ...e }))]);
  const cast = buildCast({ topic, language: 'zh', entities: [simEntity()], roster: roster1.stub, rivals: {}, tuning, simNow: SIM_10AM });
  ok(cast[0]?.source === 'sim' && cast[0].handle === 'otaku_fan', 'C1 sim 号排最前（真正的人优先）');
  ok(cast[0]?.sketch === renderSimSketch(simEntity()) && cast[0].sketch!.includes('coser'), 'C2 sim 素描由档案现渲染');
  ok(!cast.some((m) => m.handle === 'late_owl'), 'C3 夜猫子上午不进名单（活跃档窗口）');
  ok(isActiveAt('night', SIM_2AM, tuning), 'C3b 凌晨两点在夜间窗口内（跨夜 to>24）');
  const anti = cast.find((m) => m.handle === 'anti_cos');
  ok(!!anti && anti.stances.length === 2 && anti.stances.includes('attack'), 'C4 踩过这圈的号只许 attack/mock（立场账本→立场门）');
  ok(cast.find((m) => m.handle === 'zhaoqi07')?.needsSketch === true, 'C5 无素描成员标懒补');
  ok(cast.length === 4, `C6 名单按 castSize 封顶（${cast.length}）`);
  ok(buildCast({ topic: { ...topic, audience: [] }, language: 'zh', entities: [simEntity()], roster: roster1.stub, rivals: {}, tuning, simNow: SIM_10AM }).length === 0, 'C7 受众缺省/空 = 空名单（谁都不能领）');
  const msg = buildBatchUserMessage({ mode: 'loose', topic: '出cos日常', desc: '日常', language: 'zh', posts: 3, cast }, tuning);
  ok(msg.includes('(@zhaoqi07)') && msg.includes('no sketch yet'), 'C8 名单进提示词（含懒补标记）');
  ok(msg.includes('attack/mock only'), 'C9 名单行带立场范围标注');
  ok(msg.includes('write up to 3 top-level posts') && !msg.includes('bystander replies'), 'C10 松散任务只要顶层帖（回复退出预生成）');
  ok(buildBatchSystem({ contentLanguage: languageEnName('ja') }).includes('Write every item in Japanese.'), 'C11 语言指令进系统提示词（ja→Japanese）');

  console.log('D. 库存表 v9：归属列');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: 'D归属', shape: 'standalone', stance: 'support', text: '有主帖', language: 'zh', ownerUserId: '55', ownerHandle: 'zhaoqi07' },
    { kind: 'loose', lifespan: 'evergreen', topic: 'D归属', shape: 'standalone', stance: 'neutral', text: '旧无主帖', language: 'zh' },
  ], 1000);
  const owned = store.listInventory({ topic: 'D归属' }).items;
  ok(owned.find((i) => i.text === '有主帖')?.ownerUserId === '55' && owned.find((i) => i.text === '有主帖')?.ownerHandle === 'zhaoqi07', 'D1 归属列入库/读回');
  ok(owned.find((i) => i.text === '旧无主帖')?.ownerUserId === undefined, 'D2 旧无主行读回缺省（发布侧按作废处理）');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'topical', topic: 'D退潮', shape: 'standalone', stance: 'neutral', text: '时事帖', sourceTopicId: 99, ownerUserId: '55', ownerHandle: 'zhaoqi07' },
  ], 1000);
  ok(store.retireInventoryByTopicId(99) === 1 && store.listInventory({ topic: 'D退潮' }).items.length === 0, 'D3 话题退潮整批作废');
  const zhOnly = store.listLeasableInventory('D归属', 'standalone', ['support', 'neutral'], 'zh');
  ok(zhOnly.length === 2, 'D4 语言门照旧（zh 两条都领得到）');

  console.log('E. 水位补水端到端（名单→产出带归属→新素描实体化）');
  const enq: string[] = [];
  const spySched = {
    enqueue<T>(priority: string, label: string, fn: () => Promise<T>): Promise<T> {
      enq.push(`${priority}|${label}`);
      return fn();
    },
  } as unknown as LLMScheduler;
  const resolver: LlmResolver = { resolve: (role) => (role === 'batch' ? { provider: new ScriptedProvider(), model: 'fake' } : null), media: () => ({ captionEnabled: false, directVision: false }) };
  const roster2 = fakeRoster([...AMB_ENTRIES.map((e) => ({ ...e }))]);
  const entityMap = new Map<string, Entity>([['77', simEntity()]]);
  const fakeRuntime = { rngFor: () => () => 0.42 } as unknown as WorldRuntime;
  const refill = new InventoryRefill(resolver, spySched, tuning, store, new FakeApi() as unknown as ApiClient, trace, dataDir, 'admintok', entityMap, roster2.stub, {}, fakeRuntime);
  await refill.maybeRefill(SIM_10AM);
  await new Promise((r) => setTimeout(r, 200)); // 补水任务是脱钩执行的，等落库
  ok(enq.length === 3 && enq.every((e) => e.startsWith('low|Batch:')), `E1 两源三任务全走 low 档、无受众话题不产（${enq.length}）`);
  const evItems = store.listInventory({ topic: '出cos日常' }).items;
  ok(evItems.length === 3 && evItems.every((i) => i.shape === 'standalone'), 'E2 长青补水入库、只产顶层帖');
  ok(evItems.some((i) => i.ownerUserId === '77' && i.ownerHandle === 'otaku_fan'), 'E3 sim 成员条目带归属');
  ok(evItems.some((i) => i.ownerUserId === '55' && i.ownerHandle === 'zhaoqi07'), 'E4 册内成员条目带归属');
  const mintedItem = evItems.find((i) => i.ownerHandle?.startsWith('fresh_face'));
  ok(!!mintedItem && roster2.mintedCount() >= 1, 'E5 造新人条目当场实体化并绑给新号');
  ok(roster2.backfills.some((b) => b.handle === 'zhaoqi07' && b.sketch.includes('大学生')), 'E6 懒补素描回灌入册');
  const topical = store.listInventory({ topic: '新展宣布' });
  ok(topical.items.some((i) => i.kind === 'loose' && i.sourceTopicId === 7 && i.ownerUserId), 'E7 活跃话题松散补水带来源 id 与归属');
  const pkgItem = topical.items.find((i) => i.kind === 'package');
  ok(!!pkgItem?.pkg?.newPersona && pkgItem.ownerUserId === undefined, 'E8 打包根当事人现造（发布时实体化，归属列缺省）');
  ok(pkgItem?.pkg?.replies?.[0]?.speaker === 'zhaoqi07', 'E9 打包各楼说话人随树入库');
  const before = enq.length;
  await refill.maybeRefill(SIM_10AM + 60_000);
  await new Promise((r) => setTimeout(r, 100));
  ok(enq.length === before, 'E10 水位已满不再补（复检零新任务）');

  console.log('F. 调度器软过期按优先级');
  const sched = new LLMScheduler(1);
  sched.setSoftExpire({ low: 1 });
  let release!: () => void;
  const blocker = new Promise<void>((r) => { release = r; });
  const blockerP = sched.enqueue('urgent', 'blocker', () => blocker);
  const lowP = sched.enqueue('low', 'stale-low', () => Promise.resolve('low-done'));
  const normalP = sched.enqueue('normal', 'fresh-normal', () => Promise.resolve('normal-done'));
  await new Promise((r) => setTimeout(r, 30));
  release();
  await blockerP;
  const lowOut = await lowP.then(() => 'ran', (e: Error) => e.message);
  ok(lowOut === 'Task expired', 'F1 low 超过 tuning 软过期即作废');
  ok((await normalP) === 'normal-done', 'F2 normal 在默认期限内照常执行');

  console.log('G. 补货审计带内容全文与归属');
  trace.close();
  const tdb = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const brows = tdb.prepare("SELECT detail FROM gm_agent_log WHERE kind = 'batch'").all() as { detail: string }[];
  tdb.close();
  const bdetails = brows.map((r) => JSON.parse(r.detail) as { userMessage?: string; items?: { text?: string; owner?: string; pkg?: { replies?: unknown[] } }[] });
  ok(bdetails.length >= 3 && bdetails.every((d) => typeof d.userMessage === 'string' && d.userMessage!.includes('<cast>')), 'G1 每条补货审计带生成请求全文（含名单块）');
  ok(bdetails.some((d) => d.items!.some((i) => typeof i.owner === 'string' && i.owner.startsWith('@'))), 'G2 审计条目带归属');
  ok(bdetails.some((d) => d.items!.some((i) => (i.pkg?.replies?.length ?? 0) > 0)), 'G3 打包件审计带整棵回复树');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
