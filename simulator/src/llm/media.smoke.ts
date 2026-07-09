import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { LifeLineEntry, NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { ApiClient } from '../api-client.js';
import type { LLMProvider, LLMResponse } from './types.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { MediaSession, createMediaToolExecutor, shapeSearchResults, mediaToolDefs } from './media-tools.js';
import { MediaVision } from './vision.js';
import type { ContentBlock } from './types.js';
import { LlmContentSource, buildTask } from '../content-source/llm-content-source.js';
import { commitPost } from '../systems/sm/commit.js';
import type { LlmResolver } from './registry.js';
import { toolResultText } from './tools.js';

/**
 * L4 配图冒烟（纯本地，假 api / 假 store / scripted 假大模型，无需 key）：
 * 媒体工具三件（候选整形编号 / 生活线素材含回写 / 附件选定与降级）+ 注入闸（纯恒注入 / 半按 media 字段）
 * + 提交链带 mediaIds 与失败降级纯文本 + 选图质量四层（§6.4：tag 透传 / caption 批注 / alt 沉淀与只看一次 / 直传附图）。
 * 跑：npm run smoke:media -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

// ── fixture：假社交站（记录调用），假 store（内存生活线） ──

const calls: { searchMedia: unknown[][]; fromUrl: unknown[][]; createPost: unknown[][]; alt: unknown[][] } = {
  searchMedia: [], fromUrl: [], createPost: [], alt: [],
};
let fromUrlFails = false;
let createWithMediaFails = false;
let nextMediaId = 500;

/** 1x1 透明 png 的 data URL：让 fetchThumbImages 在离线冒烟里真取到字节（undici 支持 data:）。 */
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const fakeApi = {
  searchMedia: (_t: string, q: string, opts?: unknown) => {
    calls.searchMedia.push([q, opts]);
    if (q === '空') return Promise.resolve({ results: [] });
    return Promise.resolve({
      results: [
        { url: 'https://img.example/naginata-1.jpg', preview: 'p1', source: 'pixiv', title: '薙刀成品 紫渐变', width: 1200, height: 800, tags: ['naginata', 'cosplay_prop', '雷电将军'] },
        { url: 'https://img.example/naginata-2.jpg', preview: 'p2', source: 'pixiv', title: '薙刀细节 刀杆', width: 900, height: 1200, description: '刀杆接缝处的细节写真' },
        { url: 'https://img.example/naginata-3.jpg', preview: 'p3', source: 'danbooru', title: '', width: 0, height: 0 },
      ],
    });
  },
  mediaFromUrl: (_t: string, url: string, source?: string) => {
    calls.fromUrl.push([url, source]);
    if (fromUrlFails) return Promise.reject(new Error('下载失败 502'));
    return Promise.resolve({ id: nextMediaId++, type: 'image', url: `/api/media/x/file`, alt: null });
  },
  getMedia: (_t: string, id: string) =>
    Promise.resolve({ id: Number(id), type: 'image', url: `/api/media/${id}/file?w=x`, alt: id === '43' ? '切好形的泡沫板毛坯' : null }),
  updateMediaAlt: (_t: string, id: string, alt: string) => {
    calls.alt.push([id, alt]);
    return Promise.resolve();
  },
  absoluteUrl: () => TINY_PNG,
  previewProxyUrl: () => TINY_PNG,
  createPost: (_t: string, content: string, replyToId?: string, quoteOfId?: string, mediaIds?: string[]) => {
    calls.createPost.push([content, replyToId, quoteOfId, mediaIds]);
    if (mediaIds?.length && createWithMediaFails) return Promise.reject(new Error('media 400'));
    return Promise.resolve({ id: String(100 + calls.createPost.length) });
  },
  getUserPosts: () => Promise.resolve({ items: [], nextCursor: null }),
  getTimeline: () => Promise.resolve({ items: [], nextCursor: null }),
  get: () => Promise.resolve({ files: [] }),
} as unknown as ApiClient;

const lines = new Map<string, LifeLineEntry>();
const fakeStore = {
  listLifeLines: (_uid: string, opts?: { includeArchived?: boolean }) =>
    [...lines.values()].filter((l) => (opts?.includeArchived ? true : !l.archived)),
  upsertLifeLine: (_uid: string, entry: LifeLineEntry) => { lines.set(entry.id, entry); },
  searchArchivedLifeLines: () => [],
  putPostMeta: () => {},
} as unknown as NpcStateStore;

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'media-smoke';
const HANDLE = 'aeri_m';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

/** 假看图模型：数一遍编号（【图 n】）逐张回「n|假描述n」，并记录每批看了哪些编号。 */
class FakeVisionProvider implements LLMProvider {
  batches: number[][] = [];
  chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    const blocks = (params.messages[0]?.content ?? []) as ContentBlock[];
    const ns = blocks
      .filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text')
      .map((b) => /【图 (\d+)】/.exec(b.text)?.[1])
      .filter((x): x is string => Boolean(x))
      .map(Number);
    this.batches.push(ns);
    return Promise.resolve({
      content: [{ type: 'text', text: ns.map((n) => `${n}|假描述${n}`).join('\n') }],
      stopReason: 'end_turn',
      usage,
    });
  }
}

/** scripted 假大模型：RP 带媒体工具时走 搜→选→出文 三步；无工具时直接出文。 */
class FakeProvider implements LLMProvider {
  mediaSteps = 0;
  sawTools: string[][] = [];
  chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    this.sawTools.push((params.tools ?? []).map((t) => t.name));
    if (params.system.includes('档案员')) {
      return Promise.resolve({ content: [{ type: 'text', text: '（无需补充）' }], stopReason: 'end_turn', usage });
    }
    if (params.tools?.some((t) => t.name === 'attach_media')) {
      this.mediaSteps++;
      if (this.mediaSteps === 1) {
        return Promise.resolve({ content: [{ type: 'tool_use', id: 'm1', name: 'search_media', input: { query: '薙刀 成品' } }], stopReason: 'tool_use', usage });
      }
      if (this.mediaSteps === 2) {
        return Promise.resolve({ content: [{ type: 'tool_use', id: 'm2', name: 'attach_media', input: { ns: [1, 2] } }], stopReason: 'tool_use', usage });
      }
      this.mediaSteps = 0;
      return Promise.resolve({ content: [{ type: 'text', text: '成品出炉，紫色渐变漆绝了' }], stopReason: 'end_turn', usage });
    }
    return Promise.resolve({ content: [{ type: 'text', text: '纯文本产出' }], stopReason: 'end_turn', usage });
  }
}

async function run(): Promise<void> {
  writeFileSync(path.join(npcDir, 'character.yaml'), '人格特质:\n  - coser，爱发图\n', 'utf-8');
  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const scheduler = new LLMScheduler();
  const provider = new FakeProvider();
  const resolver: LlmResolver = { resolve: () => ({ provider, model: 'fake' }), media: () => ({ captionEnabled: false, directVision: false }) };

  const profile: NpcProfile = {
    userId: 7001, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: 0, morality: 0 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: '7001', displayName: 'AeriM', profile }, tuning);
  e.auth = { token: 'tok:7001', expiresAt: Date.now() + 3600_000 };
  const toolCtx = { token: 'tok:7001', adminToken: 'atok', userId: '7001', handle: HANDLE };
  const SIMNOW = 1_700_000_000_000;

  // ---- 整形（shapeSearchResults：编号 + 描述，无 URL）----
  const shaped = shapeSearchResults(
    [
      { title: 'A', source: 's1', width: 10, height: 20 },
      { title: '', source: 's2' },
      { title: 'C', source: 's3' },
    ],
    2,
  );
  ok(shaped.length === 2 && shaped[0]!.n === 1 && shaped[1]!.title === '（无题）', '整形：截到上限、编号从 1 起、无题兜底');
  ok(!JSON.stringify(shaped).includes('http'), '整形结果不含 URL（编号映射在执行器侧）');

  // ---- search_media：编号候选注册进会话 ----
  const session = new MediaSession();
  const exec = createMediaToolExecutor(fakeApi, tuning, session, { store: fakeStore, uid: '7001' });
  ok(mediaToolDefs().map((d) => d.name).join(',') === 'search_media,read_line_media,attach_media', '媒体工具三件定义齐（单一来源）');
  const sres = JSON.parse(toolResultText(await exec.execute('search_media', { query: '薙刀' }, toolCtx)));
  ok(Array.isArray(sres) && sres.length === 3 && sres[0].n === 1 && sres[0].title === '薙刀成品 紫渐变', 'search_media 返回整形编号候选');
  ok(!JSON.stringify(sres).includes('img.example'), 'search_media 输出不含原始 URL');
  ok(JSON.stringify((calls.searchMedia[0] ?? [])[1]).includes('all'), '搜图带 tuning 的 rating 缺省（all）');
  const empty = JSON.parse(toolResultText(await exec.execute('search_media', { query: '空' }, toolCtx)));
  ok(empty.results?.length === 0 && String(empty.note).includes('换关键词'), '空结果给可行动的提示');

  // ---- read_line_media：生活线素材（含归档线；已入库/外链两态）----
  lines.set('naginata', {
    id: 'naginata', title: '四月薙刀', status: '做完了', startedAt: SIMNOW - 90 * 86400_000, updatedAt: SIMNOW,
    visibility: 'public', archived: true, archivedAt: SIMNOW - 80 * 86400_000, archiveSummary: '四月赶工薙刀',
    media: [{ url: 'https://img.example/old-naginata.jpg', note: '薙刀成品照' }, { mediaId: '42', note: '开工那天的切板照' }],
  });
  const lres = JSON.parse(toolResultText(await exec.execute('read_line_media', {}, toolCtx)));
  ok(lres[0].line.includes('四月薙刀') && lres[0].line.includes('已完结'), 'read_line_media 列出归档线素材（标注已完结）');
  ok(lres[0].items.length === 2 && lres[0].items[0].title === '薙刀成品照', '素材项带编号与说明');
  const lineCandN: number = lres[0].items[0].n;
  const storedCandN: number = lres[0].items[1].n;

  // ---- attach_media：搜图候选入库 + 生活线外链入库回写 + 已入库直挂 ----
  const a1 = JSON.parse(toolResultText(await exec.execute('attach_media', { ns: [1, lineCandN, storedCandN] }, toolCtx)));
  ok(a1.attached.length === 3 && session.attachedIds().length === 3, 'attach 三件全选上');
  ok(calls.fromUrl.length === 2, '仅外链候选走 from-url 入库（已入库的直挂，2 次）');
  ok(session.attachedIds().includes('42'), '生活线已入库素材复用原 mediaId（一致性锚）');
  const wroteBack = lines.get('naginata')!.media!.find((m) => m.url === 'https://img.example/old-naginata.jpg');
  ok(!!wroteBack?.mediaId, '生活线外链素材入库后 mediaId 回写条目（下次直挂同一张）');
  const dup = JSON.parse(toolResultText(await exec.execute('attach_media', { ns: [storedCandN] }, toolCtx)));
  ok(dup.failed?.[0]?.error.includes('选过'), '重复选同一素材被拒');
  const bad = JSON.parse(toolResultText(await exec.execute('attach_media', { ns: [99] }, toolCtx)));
  ok(bad.failed?.[0]?.error.includes('编号'), '无效编号给可行动错误');
  const over = JSON.parse(toolResultText(await exec.execute('attach_media', { ns: [1, 2, 3, 4, 5, 6, 7] }, toolCtx)));
  ok(String(over.error ?? '').includes('最多'), `附件上限闸生效（media.maxAttachments）`);
  // 入库失败：不入附件、报给 LLM
  fromUrlFails = true;
  const s2 = new MediaSession();
  const exec2 = createMediaToolExecutor(fakeApi, tuning, s2, { store: fakeStore, uid: '7001' });
  await exec2.execute('search_media', { query: '薙刀' }, toolCtx);
  const aFail = JSON.parse(toolResultText(await exec2.execute('attach_media', { ns: [1] }, toolCtx)));
  ok(aFail.failed?.length === 1 && s2.attachedIds().length === 0, '入库失败：附件不入、错误报给 LLM（可换素材或纯文本发）');
  fromUrlFails = false;

  // ---- 选图质量 §6.4 第 1 层：源 tag / 描述透传进候选整形 ----
  const shapedTags = shapeSearchResults(
    [{ title: 'A', source: 's', tags: ['t1', 't2', 't3'], description: '源侧描述' }],
    5,
    2,
  );
  ok(
    Array.isArray(shapedTags[0]!.tags) && (shapedTags[0]!.tags as string[]).length === 2 && shapedTags[0]!.desc === '源侧描述',
    '整形透传 tags（按上限截）与源侧描述',
  );
  ok(Array.isArray(sres[0].tags) && sres[0].tags.includes('naginata'), 'search_media 候选带源 tag');
  ok(sres[1].desc === '刀杆接缝处的细节写真', 'search_media 候选带源侧描述');
  ok(typeof (await exec.execute('search_media', { query: '薙刀' }, toolCtx)) === 'string', '开关全关：工具结果纯文本（不带缩略图）');

  // ---- §6.4 第 2/3/4 层：caption 批注 / alt 只看一次与沉淀 / 直传附图 ----
  const fakeVision = new FakeVisionProvider();
  const visionResolver: LlmResolver = {
    resolve: (role) => (role === 'vision' ? { provider: fakeVision, model: 'v', vision: true } : { provider, model: 'fake' }),
    media: () => ({ captionEnabled: true, directVision: true }),
  };
  const s3 = new MediaSession();
  const exec3 = createMediaToolExecutor(fakeApi, tuning, s3, {
    store: fakeStore, uid: '7001',
    vision: new MediaVision(visionResolver, fakeApi, tuning),
    directVision: true,
  });
  const r3 = await exec3.execute('search_media', { query: '薙刀' }, toolCtx);
  ok(typeof r3 !== 'string' && (r3.images?.length ?? 0) === 3, '直传开启：工具结果携带 3 张候选缩略图');
  const rows3 = JSON.parse(toolResultText(r3).split('\n')[0]!);
  ok(rows3.every((row: { desc?: string }) => String(row.desc ?? '').includes('假描述')), 'caption 批注：候选行带看图产的中文描述');
  ok(fakeVision.batches.length === 1 && fakeVision.batches[0]!.length === 3, 'caption 一批一次调用（3 张图一次看完）');
  ok(toolResultText(r3).includes('附缩略图'), '直传结果注明附图与编号顺序');

  lines.set('naginata2', {
    id: 'naginata2', title: '重做减重版薙刀', status: '打磨中', startedAt: SIMNOW, updatedAt: SIMNOW,
    visibility: 'public',
    media: [{ mediaId: '43', note: '毛坯照' }, { mediaId: '42', note: '切板照' }],
  });
  fakeVision.batches = [];
  calls.alt = [];
  const lr3 = JSON.parse(toolResultText(await exec3.execute('read_line_media', {}, toolCtx)).split('\n')[0]!);
  const line2 = (lr3 as Array<{ line: string; items: Array<{ title: string; desc?: string }> }>).find((g) => g.line.includes('重做减重版'))!;
  ok(line2.items.find((i) => i.title === '毛坯照')?.desc === '切好形的泡沫板毛坯', '已入库媒体直接读 alt（不再看图）');
  ok(fakeVision.batches.length === 1 && !fakeVision.batches.flat().some((n) => s3.get(n)?.mediaId === '43'), '有 alt 的不进 caption 批（同图只看一次）');
  ok(line2.items.find((i) => i.title === '切板照')?.desc?.includes('假描述') === true, '没 alt 的已入库媒体看一次图得描述');
  await new Promise((r) => setTimeout(r, 20)); // alt 沉淀是 fire-and-forget，等一拍
  ok(calls.alt.some(([id, alt]) => id === '42' && String(alt).includes('假描述')), '刚看过的已入库媒体把描述沉淀写回 alt');

  // attach 入库时机的沉淀：搜图候选（本轮已 caption）入库后描述随之落 alt
  calls.alt = [];
  const a3 = JSON.parse(toolResultText(await exec3.execute('attach_media', { ns: [rows3[0].n] }, toolCtx)));
  ok(a3.attached.length === 1, 'vision 在场时 attach 照常入库');
  await new Promise((r) => setTimeout(r, 20));
  ok(calls.alt.length === 1 && String(calls.alt[0]![1]).includes('假描述'), '入库时机沉淀：现成 caption 直接写 alt（不再看图）');
  ok(fakeVision.batches.length === 1, '沉淀未触发第二次看图调用');

  // ---- 注入闸（§6.2）：纯恒注入 / 半按 media 字段 / 不注入无从配图 ----
  const ctx = { tuning, simNow: SIMNOW, store: fakeStore, log: () => {} } as unknown as EngineCtx;
  const llm = new LlmContentSource(resolver, scheduler, fakeApi, dataDir, 'atok');
  provider.sawTools = [];
  const rcPure = await llm.render({ entity: e, shape: 'standalone' }, ctx, () => 0.5);
  const rpToolSets = provider.sawTools.filter((t) => t.includes('attach_media'));
  ok(rpToolSets.length > 0, '纯 LLM：媒体工具恒注入');
  ok(rcPure?.mediaIds?.length === 2 && rcPure.text === '成品出炉，紫色渐变漆绝了', `纯 LLM 产出文本+附件（mediaIds=${JSON.stringify(rcPure?.mediaIds)}）`);

  const halfE = { ...e, profile: { ...e.profile, drivingMode: 'half_llm' as const } } as typeof e;
  provider.sawTools = [];
  const rcHalfNo = await llm.render({ entity: halfE, shape: 'standalone' }, ctx, () => 0.5);
  ok(provider.sawTools.every((t) => !t.includes('attach_media')), '半 LLM 无 media 字段：不注入媒体工具（无从配图）');
  ok(rcHalfNo?.text === '纯文本产出' && !rcHalfNo?.mediaIds, '半 LLM 不注入时走单次调用、纯文本');

  provider.sawTools = [];
  const rcHalfYes = await llm.render({ entity: halfE, shape: 'standalone', media: { count: 2 } }, ctx, () => 0.5);
  ok(provider.sawTools.some((t) => t.includes('attach_media')), '半 LLM 带 media 字段：注入媒体工具');
  ok(rcHalfYes?.mediaIds?.length === 2, '半 LLM 注入后产出附件');
  const halfTask = buildTask({ entity: halfE, shape: 'standalone', media: { count: 2 } });
  ok(halfTask.includes('Attach about 2 image(s)'), '半 LLM 任务块带引擎的配图张数要求');
  ok(!buildTask({ entity: halfE, shape: 'standalone' }).includes('Attach'), '不配图时任务块无配图行（不写"不要配图"式叮嘱）');
  ok(!buildTask({ entity: e, shape: 'standalone' }).includes('Attach'), '纯 LLM 任务块不带配图指令（配不配归她）');

  // ---- 提交链：带 mediaIds 发帖 + 挂载失败降级纯文本照发 ----
  const commitCtx = {
    api: fakeApi, tuning, simNow: SIMNOW, log: () => {},
    store: fakeStore,
    trace: { emit: () => {} },
    runtime: { sceneHeatOf: () => 0, bumpSceneHeat: () => {}, paceAllow: () => true },
  } as unknown as EngineCtx;
  calls.createPost = [];
  const c1 = await commitPost(e, { text: '带图帖', shape: 'standalone', source: 'llm', mediaIds: ['501', '502'] }, commitCtx);
  ok(c1?.mediaAttached === true && JSON.stringify(calls.createPost[0]?.[3]) === '["501","502"]', '提交链把 mediaIds 传到发帖');
  createWithMediaFails = true;
  calls.createPost = [];
  const c2 = await commitPost(e, { text: '降级帖', shape: 'standalone', source: 'llm', mediaIds: ['501'] }, commitCtx);
  ok(!!c2 && c2.mediaAttached === false, '媒体挂载失败：降级纯文本照发（帖子发出、mediaAttached=false）');
  ok(calls.createPost.length === 2 && calls.createPost[1]?.[3] === undefined, '降级重发不带 mediaIds');
  createWithMediaFails = false;
  const c3 = await commitPost(e, { text: '无图帖', shape: 'standalone', source: 'llm' }, commitCtx);
  ok(c3?.mediaAttached === false, '无媒体照常发（mediaAttached=false）');
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
