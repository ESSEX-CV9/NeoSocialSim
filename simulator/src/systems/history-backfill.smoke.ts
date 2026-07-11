import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { AmbientEntry } from '../ambient/types.js';
import type { ContentBlock, LLMProvider, LLMResponse, ToolDefinition } from '../llm/types.js';
import type { TopicRegistry, TopicInfo } from './sm/topic-registry.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { HistoryBackfill } from './history-backfill.js';
import type { HistoryCommitRequest, HistoryDraftRequest } from '@socialsim/shared';

/**
 * 铺历史冒烟（清单 #30，自带 fixture 现写现清、零真 LLM）：
 *  A 草稿——坏输入拦截（时间段/空话题/无档案话题）、组不出名单记 notes；
 *  B 草稿产出——松散帖时刻落在时间段内、说话人昵称补齐、现造条目带素描、主角经 includeDriven 进名单；
 *  C 草稿热帖串——拍平成楼层（根帖 parent -1、现造根、楼中楼）、根帖时刻在段内；
 *  D 入库松散——回溯 createdAt、handle→id 解析、现造当场建号；
 *  E 入库热帖串——根帖先落、回复挂 replyToId、时刻依次略后、楼主=根帖作者、说话人解析不出跳过；
 *  F 顶层帖自动注水——有粉丝盘子的号注水（复用 counts-formula，老帖=饱和）、粉丝 0 不注、回复不注。
 * 跑：npm run smoke:history -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

/** 按工具选剧本：submit_inventory → 松散批（含主角说话人）；submit_package → 现造根 + 回复树。 */
class ScriptedProvider implements LLMProvider {
  chat(req: { tools?: ToolDefinition[] }): Promise<LLMResponse> {
    const tool = req.tools?.[0]?.name ?? '';
    let blocks: ContentBlock[];
    if (tool === 'submit_inventory') {
      blocks = [{
        type: 'tool_use', id: 't1', name: 'submit_inventory',
        input: {
          items: [
            { text: '这套终于出了，蹲蹲', stance: 'support', speaker: '@otaku_fan', genre: '安利' },
            { text: '当年第一次出这个角色，紧张死了', stance: 'earnest', speaker: 'aeri_cos' },
            { text: '刚入坑就看到这套', stance: 'neutral', speaker: 'new', newSketch: '刚入坑的高中生' },
          ],
        },
      } as ContentBlock];
    } else {
      blocks = [{
        type: 'tool_use', id: 't2', name: 'submit_package',
        input: {
          post: '当年这场撕逼真的炸了', postStance: 'earnest',
          postSpeaker: 'new', postNewSketch: '事件当事人本人',
          replies: [
            { text: '我记得这事', stance: 'support', speaker: 'zhaoqi07' },
            { text: '楼上说的对，补个时间线', stance: 'earnest', speaker: 'otaku_fan', parent: 0 },
          ],
        },
      } as ContentBlock];
    }
    return Promise.resolve({ content: blocks, stopReason: 'tool_use', usage });
  }
}

/** 发帖客户端桩：记录 adminCreatePost（含回溯 createdAt/replyToId），handle→id 查表。 */
class FakeApi {
  posts: Array<{ id: string; authorId: string; content: string; createdAt?: number; replyToId?: string }> = [];
  private nextId = 1000;
  adminCreatePost(_t: string, body: { authorId: string; content: string; createdAt?: number; replyToId?: string }): Promise<{ id: string }> {
    const id = String(this.nextId++);
    this.posts.push({ id, ...body });
    return Promise.resolve({ id });
  }
  getUserByHandle(handle: string): Promise<{ user?: { id?: number; followerCount?: number } }> {
    const map: Record<string, number> = { otaku_fan: 77, aeri_cos: 88, zhaoqi07: 55 };
    const id = map[handle.toLowerCase().replace(/^@/, '')];
    return Promise.resolve(id ? { user: { id, followerCount: 0 } } : {});
  }
  counts: Array<{ postId: string; deltas: { viewCount?: number; likeCount?: number; repostCount?: number } }> = [];
  adminUpdateCounts(_t: string, postId: string, deltas: { viewCount?: number; likeCount?: number; repostCount?: number }): Promise<void> {
    this.counts.push({ postId, deltas });
    return Promise.resolve();
  }
}

/** 人口册桩：listForCast/mintWithSketch/persist/getDefaultLanguage（HistoryBackfill 只碰这几件）。 */
function fakeRoster(entries: AmbientEntry[]) {
  let minted = 0;
  return {
    mintedCount: () => minted,
    stub: {
      listForCast: (_l: string, _n: number, limit: number) => entries.slice(0, limit),
      mintWithSketch: async (sketch: string, language: string | undefined) => {
        minted++;
        const e: AmbientEntry = {
          userId: `99${minted}`, handle: `fresh_${minted}`, displayName: `新面孔${minted}`,
          language: language ?? 'zh', style: '中文梗名', sketch, usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [],
        };
        entries.push(e);
        return e;
      },
      persist: () => {},
      getDefaultLanguage: () => 'zh',
    } as unknown as AmbientRoster,
  };
}

/** 一个被驱动号 fixture（buildCast 碰 profile/auth；注水碰 flags.syntheticFollowers）。 */
function entity(userId: string, handle: string, displayName: string, mode: string, followers = 0): Entity {
  return {
    profile: {
      userId, handle, displayName, drivingMode: mode, degradePolicy: 'degrade',
      alignment: { lawfulness: 0, morality: 0 }, persona: {}, archetype: 'regular',
      interests: ['出cos'], factions: ['coser'], stances: {},
    },
    auth: { token: 'tok' },
    flags: { syntheticFollowers: followers },
  } as unknown as Entity;
}

const AMB: AmbientEntry[] = [
  { userId: '55', handle: 'zhaoqi07', displayName: '半岛旧梦', language: 'zh', style: '中文梗名', sketch: 'cos新人', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] },
];

async function run(): Promise<void> {
  const cfg = loadConfig();
  const dataDir = cfg.dataDir;
  const WORLD = 'history-smoke';
  const worldDir = path.join(dataDir, 'worlds', WORLD);
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(path.join(worldDir, 'topics', '出cos日常'), { recursive: true });
  writeFileSync(path.join(worldDir, 'topics', '出cos日常', 'dossier.json'),
    JSON.stringify({ lifespan: 'evergreen', background: '出cos的日常分享', audience: ['coser'], keywords: ['出cos'] }), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);

  const provider = new ScriptedProvider();
  const resolver = {
    resolve: (role: string) => (role === 'batch' ? { provider, model: 'test', vision: false } : null),
    media: () => ({ captionEnabled: false, directVision: false }),
  } as unknown as LlmResolver;
  const scheduler = new LLMScheduler();
  const runtime = new WorldRuntime();
  const topicReg = {
    get: (name: string | undefined) =>
      name === '活跃话题' ? ({ name, audience: ['coser'], keywords: ['热'], lifespan: 'topical', heat: 0.6 } as TopicInfo) : undefined,
  } as unknown as TopicRegistry;

  const entities = new Map<string, Entity>([
    ['77', entity('77', 'otaku_fan', '阿宅', 'pure_sim', 10000)], // 粉丝盘子 → 历史帖注水
    ['88', entity('88', 'aeri_cos', '大凤', 'pure_llm')], // 主角：只有 includeDriven 才进名单
  ]);
  const roster = fakeRoster([...AMB.map((e) => ({ ...e }))]);
  const api = new FakeApi();

  const hb = new HistoryBackfill(
    resolver, scheduler, tuning, api as unknown as ApiClient,
    dataDir, 'admin-key', entities, roster.stub, {}, runtime, topicReg, 'zh',
  );

  const FROM = new Date(2026, 0, 1, 9, 0, 0).getTime();
  const TO = new Date(2026, 2, 1, 9, 0, 0).getTime();

  console.log('A. 草稿：坏输入与跳过');
  ok(!(await hb.draft({ topics: ['出cos日常'], fromSim: TO, toSim: FROM, postsPerTopic: 3, includePackages: false }, TO)).ok, 'A1 时间段结束早于开始 → 拒绝');
  ok(!(await hb.draft({ topics: [], fromSim: FROM, toSim: TO, postsPerTopic: 3, includePackages: false }, TO)).ok, 'A2 未选话题 → 拒绝');
  const noDossier = await hb.draft({ topics: ['查无此题'], fromSim: FROM, toSim: TO, postsPerTopic: 3, includePackages: false }, TO);
  ok(noDossier.ok && noDossier.posts.length === 0 && !!noDossier.notes?.some((n) => n.includes('查无此题')), 'A3 无档案且不在注册表的话题 → 空产出 + notes 记');

  console.log('B. 草稿：松散产出');
  const req: HistoryDraftRequest = { topics: ['出cos日常'], fromSim: FROM, toSim: TO, postsPerTopic: 3, includePackages: true };
  const d = await hb.draft(req, TO);
  ok(d.ok && d.posts.length === 3, `B1 三条合法松散帖（${d.posts.length}）`);
  ok(d.posts.every((p) => p.atSim >= FROM && p.atSim <= TO), 'B2 每条时刻落在时间段内');
  ok(d.posts.find((p) => p.speaker === 'otaku_fan')?.displayName === '阿宅', 'B3 现成说话人补昵称供审核显示');
  ok(d.posts.some((p) => !p.speaker && p.newSketch === '刚入坑的高中生'), 'B4 现造条目带素描、无 speaker');
  ok(d.posts.some((p) => p.speaker === 'aeri_cos'), 'B5 主角（pure_llm）经 includeDriven 进名单、有历史帖');

  console.log('C. 草稿：热帖串');
  ok(d.threads.length === 1, `C1 生成一串（${d.threads.length}）`);
  const th = d.threads[0]!;
  ok(th.nodes[0]?.parent === -1 && th.nodes[0]?.newSketch === '事件当事人本人', 'C2 根帖 parent -1、现造当事人');
  ok(th.nodes.some((n) => n.parent === 0 && n.speaker === 'zhaoqi07'), 'C3 回复挂根帖（parent 0）');
  ok(th.nodes.some((n) => n.parent >= 0 && n.speaker === 'otaku_fan'), 'C4 楼中楼（parent 指向某回复）');
  ok(th.atSim >= FROM && th.atSim <= TO, 'C5 根帖时刻在时间段内');

  console.log('D. 入库：松散');
  const commitReq: HistoryCommitRequest = {
    posts: [
      { id: 'x1', topic: 'T', speaker: 'otaku_fan', text: '历史帖一', stance: 'neutral', atSim: FROM + 1000 },
      { id: 'x2', topic: 'T', newSketch: '路人素描', text: '历史帖二', stance: 'neutral', atSim: FROM + 2000 },
    ],
    threads: [{
      id: 't1', topic: 'T', atSim: FROM + 5000,
      nodes: [
        { text: '根帖', stance: 'earnest', speaker: 'otaku_fan', parent: -1 },
        { text: '回复A', stance: 'support', speaker: 'zhaoqi07', parent: 0 },
        { text: '楼主再说一句', stance: 'earnest', op: true, parent: 0 },
        { text: '查无此人回复', stance: 'neutral', speaker: 'ghost_missing', parent: 0 },
      ],
    }],
  };
  const c = await hb.commit(commitReq, TO);
  const p1 = api.posts.find((p) => p.content === '历史帖一');
  ok(!!p1 && p1.authorId === '77' && p1.createdAt === FROM + 1000, 'D1 现成说话人 handle→id、回溯 createdAt');
  const p2 = api.posts.find((p) => p.content === '历史帖二');
  ok(!!p2 && p2.authorId.startsWith('99') && roster.mintedCount() === 1, 'D2 现造说话人当场建号发帖');

  console.log('E. 入库：热帖串');
  const root = api.posts.find((p) => p.content === '根帖');
  ok(!!root && root.authorId === '77' && root.createdAt === FROM + 5000 && root.replyToId === undefined, 'E1 根帖先落、无 replyToId、时刻=根帖时刻');
  const rA = api.posts.find((p) => p.content === '回复A');
  ok(!!rA && rA.replyToId === root!.id && (rA.createdAt ?? 0) > (root!.createdAt ?? 0), 'E2 回复挂根帖 replyToId、时刻略后于根帖');
  const opReply = api.posts.find((p) => p.content === '楼主再说一句');
  ok(!!opReply && opReply.authorId === '77', 'E3 楼主再发言 = 根帖作者');
  ok(!api.posts.some((p) => p.content === '查无此人回复'), 'E4 说话人解析不出的楼跳过（不落库）');
  ok(c.postsCreated === 3 && c.repliesCreated === 2 && c.minted === 1, `E5 计数正确（顶层 ${c.postsCreated}/回复 ${c.repliesCreated}/建号 ${c.minted}）`);
  ok(!!c.notes?.some((n) => n.includes('查无此人') || n.includes('解析失败')), 'E6 跳过的楼记进 notes');

  console.log('F. 顶层帖自动注水（复用 counts-formula）');
  const inflated1 = api.counts.find((x) => x.postId === p1!.id);
  ok(!!inflated1 && (inflated1.deltas.viewCount ?? 0) > 0, 'F1 有粉丝盘子的说话人 → 顶层历史帖注水（浏览>0）');
  ok(!api.counts.some((x) => x.postId === p2!.id), 'F2 现造路人（粉丝盘子 0）→ 不注水（省调用）');
  ok(api.counts.some((x) => x.postId === root!.id), 'F3 打包串根帖（顶层）注水');
  ok(!api.counts.some((x) => x.postId === rA!.id), 'F4 回复不注水（保持真实数）');

  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nhistory-backfill 冒烟：${passed} 通过，${failed} 失败`);
  if (failed) process.exit(1);
}

void run();
