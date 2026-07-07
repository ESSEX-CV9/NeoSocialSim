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
import type { ContentBlock, LLMProvider, LLMResponse, ToolDefinition } from '../llm/types.js';
import { buildBatchSystem, buildBatchUserMessage, parseLooseItems, parsePackage, runBatchGeneration } from '../agents/batch.js';
import { languageEnName } from '../prompt/content-language.js';
import { InventoryRefill } from './inventory-refill.js';

/**
 * L5-2 话题库存生产冒烟（纯本地，自带 fixture 现写现清）：
 *  A 批量产出闭集——非法立场/形态/空文丢弃（没打对标记等于没打）；
 *  B 打包树——parent 索引成楼中楼、非法引用回落根帖、整树楼层关系完整；
 *  C 任务消息——条数/立场配比/关键词进提示词；
 *  D 库存表 v4——入库/查询/水位计数/复用闸（次数封顶退役）/话题退潮整批作废；
 *  E 水位补水——长青（世界文件）与活跃（topics 表）两源触发、low 档入队、在飞守卫、审计入 gm_agent_log；
 *  F 调度器软过期——按优先级取 tuning 值（low 过期作废、normal 存活、urgent 缺省不过期）。
 * 跑：npm run smoke:inventory -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

/** 按请求带的工具选剧本：submit_inventory → 松散批（含坏条目）；submit_package → 打包树（含坏条目）。 */
class ScriptedProvider implements LLMProvider {
  calls: string[] = [];
  chat(req: { tools?: ToolDefinition[] }): Promise<LLMResponse> {
    const tool = req.tools?.[0]?.name ?? '';
    this.calls.push(tool);
    let blocks: ContentBlock[];
    if (tool === 'submit_inventory') {
      blocks = [{
        type: 'tool_use', id: 't1', name: 'submit_inventory',
        input: { items: [
          { text: '这话题真是常聊常新', shape: 'standalone', stance: 'earnest', genre: '闲聊' },
          { text: '蹲一个后续', shape: 'reply', stance: 'neutral' },
          { text: '立场非法的一条', shape: 'reply', stance: '狂热' },
          { text: '形态非法的一条', shape: 'quote', stance: 'support' },
          { text: '   ', shape: 'reply', stance: 'support' },
          { text: '不行就是不行', shape: 'reply', stance: 'attack' },
        ] },
      } as ContentBlock];
    } else {
      blocks = [{
        type: 'tool_use', id: 't2', name: 'submit_package',
        input: {
          post: '爆了爆了，这事必须聊聊', postStance: 'earnest',
          replies: [
            { text: '楼主说得对', stance: 'support' },
            { text: '楼上醒醒', stance: 'mock', parent: 0 },
            { text: '有一说一确实', stance: 'earnest' },
            { text: 'parent 越界的回落根帖', stance: 'neutral', parent: 99 },
            { text: '立场非法丢弃', stance: '路过' },
          ],
        },
      } as ContentBlock];
    }
    return Promise.resolve({ content: blocks, stopReason: 'tool_use', usage });
  }
}

class FakeApi {
  getActiveTopics(): Promise<{ topics: unknown[] }> {
    return Promise.resolve({ topics: [{ id: 7, title: '新展宣布', description: '本地漫展官宣了阵容，圈内炸锅', tags: ['漫展'] }] });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'inventory-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
writeFileSync(path.join(worldDir, 'evergreen-topics.json'), JSON.stringify({
  '通勤吐槽': { desc: '早晚高峰的抱怨与自嘲，大家都懂', keywords: ['地铁', '早八'] },
}), 'utf-8');
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  // 水位 1/1：一批产出即满，供 E5 断言"满水位不再补"；D 段用独立话题名不干扰两源。
  inventory: { checkIntervalRealMs: 0, watermark: { standalone: 1, reply: 1 }, batchSize: { posts: 2, replies: 2 }, packageReplies: [2, 3] },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);

async function run(): Promise<void> {
  console.log('A/B/C. 批量生成 agent');
  const provider = new ScriptedProvider();
  const scheduler = new LLMScheduler();
  const loose = await runBatchGeneration(provider, 'fake', scheduler, tuning, {
    mode: 'loose', topic: '通勤吐槽', desc: '早晚高峰', keywords: ['地铁'], language: 'zh', posts: 2, replies: 2,
  });
  ok(loose.loose.length === 3, `A1 非法立场/形态/空文被丢弃（6 条剧本 → ${loose.loose.length} 条合法）`);
  ok(loose.loose.every((i) => ['attack', 'mock', 'support', 'earnest', 'neutral'].includes(i.stance)), 'A2 留存条目立场全在闭集内');
  ok(loose.loose.some((i) => i.shape === 'standalone') && loose.loose.some((i) => i.shape === 'reply'), 'A3 帖与回复都是一等公民');

  const pkgRes = await runBatchGeneration(provider, 'fake', scheduler, tuning, {
    mode: 'package', topic: '新展宣布', desc: '突发热点', language: 'zh', replies: [2, 3],
  });
  const pkg = pkgRes.pkg!;
  ok(!!pkg && pkg.text.includes('爆了'), 'B1 打包根帖解析');
  ok(pkg.replies?.length === 3, `B2 直接回复 3 条（含越界 parent 回落根帖），非法立场丢弃`);
  ok(pkg.replies?.[0]?.replies?.[0]?.text === '楼上醒醒', 'B3 parent 索引成楼中楼（楼层关系完整）');

  const msg = buildBatchUserMessage({ mode: 'loose', topic: '通勤吐槽', desc: '早晚高峰', keywords: ['地铁', '早八'], language: 'ja', posts: 2, replies: 2 }, tuning);
  ok(msg.includes('write 2 top-level posts') && msg.includes('2 bystander replies'), 'C1 任务消息带条数（占位符回填）');
  ok(msg.includes('地铁') && msg.includes('support ≈'), 'C2 关键词与立场配比进提示词');
  ok(buildBatchSystem({ contentLanguage: languageEnName('ja') }).includes('Write every item in Japanese.'), 'C2b 语言指令进系统提示词（ja→Japanese）');
  ok(parseLooseItems([{ type: 'text', text: '没调工具' } as ContentBlock]).length === 0 && parsePackage([]) === null, 'C3 无工具产出安全为空');

  console.log('D. 库存表（npc-state.db v4）');
  const n = store.insertInventoryItems(
    loose.loose.map((i) => ({ kind: 'loose' as const, lifespan: 'evergreen' as const, topic: 'D闲聊', shape: i.shape, stance: i.stance, ...(i.genre ? { genre: i.genre } : {}), text: i.text })),
    1000,
  );
  ok(n === 3, `D1 批量入库 ${n} 条`);
  store.insertInventoryItems([{ kind: 'package', lifespan: 'topical', topic: 'D热点', shape: 'standalone', stance: pkg.stance, text: pkg.text, pkg, sourceTopicId: 99 }], 1000);
  ok(store.countInventory('D闲聊', 'reply') === 2, 'D2 水位计数按话题×形态');
  const listed = store.listInventory({ topic: 'D热点' });
  ok(listed.items.length === 1 && listed.items[0]!.pkg?.replies?.length === 3, 'D3 打包整树存取往返');
  ok(listed.counts['D闲聊']?.reply === 2 && listed.counts['D热点']?.standalone === 1, 'D4 counts 水位一览');
  const itemId = store.listInventory({ topic: 'D闲聊', shape: 'reply' }).items[0]!.id;
  store.markInventoryUse(itemId, 2000, 2);
  const afterOne = store.listInventory({ topic: 'D闲聊', shape: 'reply' }).items.find((i) => i.id === itemId);
  ok(afterOne?.usedCount === 1 && afterOne.lastUsedAtSim === 2000 && !afterOne.retired, 'D5 记取用：次数+1、刷新时刻');
  store.markInventoryUse(itemId, 3000, 2);
  ok(store.listInventory({ topic: 'D闲聊', shape: 'reply' }).items.every((i) => i.id !== itemId), 'D6 次数到顶退役（默认查询不再返回）');
  ok(store.retireInventoryByTopicId(99) === 1 && store.listInventory({ topic: 'D热点' }).items.length === 0, 'D7 话题退潮整批作废');

  // D8 语言门（v7）：库存带语言，领取按语言筛（旧库 null 语言向后兼容）。
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: 'D语言', shape: 'standalone', stance: 'neutral', text: '中文帖', language: 'zh' },
    { kind: 'loose', lifespan: 'evergreen', topic: 'D语言', shape: 'standalone', stance: 'neutral', text: '日文帖', language: 'ja' },
    { kind: 'loose', lifespan: 'evergreen', topic: 'D语言', shape: 'standalone', stance: 'support', text: '旧库无语言' }, // language 缺省 → null
  ], 1000);
  const zhOnly = store.listLeasableInventory('D语言', 'standalone', ['neutral'], 2000, 0, 'zh');
  ok(zhOnly.length === 1 && zhOnly[0]!.language === 'zh', 'D8 语言门：只领同语言库存（zh）');
  const jaOnly = store.listLeasableInventory('D语言', 'standalone', ['neutral'], 2000, 0, 'ja');
  ok(jaOnly.length === 1 && jaOnly[0]!.text === '日文帖', 'D8b 另一语言各归各（ja）');
  ok(store.listLeasableInventory('D语言', 'standalone', ['neutral'], 2000, 0).length === 2, 'D8c 不给语言=不限');
  ok(store.listLeasableInventory('D语言', 'standalone', ['support'], 2000, 0, 'ja').length === 1, 'D8d 旧库 null 语言条目任何语言都领得到（向后兼容）');

  console.log('E. 水位补水');
  const enq: string[] = [];
  const spySched = {
    enqueue<T>(priority: string, label: string, fn: () => Promise<T>): Promise<T> {
      enq.push(`${priority}|${label}`);
      return fn();
    },
  } as unknown as LLMScheduler;
  const resolver: LlmResolver = { resolve: (role) => (role === 'batch' ? { provider: new ScriptedProvider(), model: 'fake' } : null), media: () => ({ captionEnabled: false, directVision: false }) };
  const refill = new InventoryRefill(resolver, spySched, tuning, store, new FakeApi() as unknown as ApiClient, trace, dataDir, 'admintok');
  await refill.maybeRefill(5000);
  await new Promise((r) => setTimeout(r, 150)); // 补水任务是脱钩执行的，等落库
  ok(enq.length === 3 && enq.every((e) => e.startsWith('low|Batch:')), `E1 两源三任务全走 low 档（${enq.join(' / ')}）`);
  ok(store.countInventory('通勤吐槽', 'standalone') > 0, 'E2 长青话题（世界文件）补水入库');
  const topical = store.listInventory({ topic: '新展宣布' });
  ok(topical.items.some((i) => i.kind === 'loose' && i.sourceTopicId === 7), 'E3 活跃话题（topics 表）松散补水带来源 id');
  ok(topical.items.some((i) => i.kind === 'package'), 'E4 活跃话题打包保底');
  const before = enq.length;
  await refill.maybeRefill(6000);
  await new Promise((r) => setTimeout(r, 100));
  ok(enq.length === before, 'E5 水位已满不再补（复检零新任务）');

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

  console.log('G. 补货审计带内容全文（观测面板可见具体补了什么）');
  trace.close();
  const tdb = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const brows = tdb.prepare("SELECT detail FROM gm_agent_log WHERE kind = 'batch'").all() as { detail: string }[];
  tdb.close();
  const bdetails = brows.map((r) => JSON.parse(r.detail) as { userMessage?: string; items?: { text?: string; pkg?: { replies?: unknown[] } }[] });
  ok(bdetails.length >= 3 && bdetails.every((d) => typeof d.userMessage === 'string' && d.userMessage!.length > 0), 'G1 每条补货审计带生成请求全文');
  ok(bdetails.every((d) => (d.items?.length ?? 0) > 0 && d.items!.every((i) => typeof i.text === 'string' && i.text.length > 0)), 'G2 每条补货审计带入库条目全文');
  ok(bdetails.some((d) => d.items!.some((i) => (i.pkg?.replies?.length ?? 0) > 0)), 'G3 打包件审计带整棵回复树');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
