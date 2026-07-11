import path from 'node:path';
import { rmSync, mkdirSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { ApiClient } from '../api-client.js';
import type { LLMProvider, LLMResponse } from '../llm/types.js';
import { parseSimDate, toolResultText } from '../llm/tools.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { buildCaUserMessage, createCaToolExecutor, familiaritySearchHint, runContextAssembly, type CaBriefing } from './ca.js';
import type { TraceSink } from '../trace/trace-sink.js';

/**
 * CA 检索面冒烟（L3，纯本地，mock api + FakeProvider）：
 *  parseSimDate 本地时区口径；store 归档生活线检索（关键字命中/只搜本人/LIKE 转义/空词列全）；
 *  组合执行器（归档工具进定义、写工具不进、归档命中返回全文）；
 *  定向检索工具把 author/日期参数正确拼进请求（mock api 捕获）；
 *  简报含两张索引卡；runContextAssembly 自装配索引卡并跑通 agentic 循环。
 * 跑：npm run smoke:ca -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'ca-smoke';
const HANDLE = 'aeri_ca';
const UID = '9301';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const NOW = Date.parse('2026-07-03T20:00:00');
const APRIL = Date.parse('2026-04-05T21:30:00');

/** mock ApiClient：捕获定向检索的入参，返回可断言的固定数据。 */
const calls: Record<string, unknown[]> = { searchPosts: [], getUserPosts: [], getUserInteractions: [], get: [] };
const fakeApi = {
  searchPosts: (query: string, _token?: string, limit?: number, filter?: unknown) => {
    calls.searchPosts!.push({ query, limit, filter });
    return Promise.resolve({ items: [{ id: 14, author: { handle: HANDLE }, createdAt: APRIL, content: '薙刀开工' }], nextCursor: null });
  },
  getUserPosts: (handle: string, _token?: string, limit?: number, range?: unknown) => {
    calls.getUserPosts!.push({ handle, limit, range });
    return Promise.resolve({ items: [], nextCursor: null });
  },
  getUserInteractions: (handle: string, other: string, _token?: string, limit?: number, filter?: unknown) => {
    calls.getUserInteractions!.push({ handle, other, limit, filter });
    return Promise.resolve({
      items: [{ id: 15, author: { handle: 'fan' }, createdAt: APRIL + 60_000, content: '什么材料', inReplyTo: { author: { handle: HANDLE }, content: '薙刀开工' } }],
      nextCursor: null,
    });
  },
  get: (p: string) => {
    calls.get!.push(p);
    if (p === '/api/admin/lore') return Promise.resolve({ files: [{ filename: 'world/coser圈.md', summary: '本世界 cos 圈生态一页速览' }] });
    return Promise.resolve({});
  },
  // 公开资料端点：故意混入引擎字段，断言白名单剥除（盲评原则）
  getUserByHandle: (handle: string) =>
    Promise.resolve({
      user: {
        id: 5, handle, displayName: '某人', bio: '日常号', verified: 'none',
        followerCount: 12, followingCount: 3, postCount: 40, location: null, website: null,
        drivingMode: 'pure_sim', isBot: true, followedByViewer: false,
      },
    }),
} as unknown as ApiClient;

/** 脚本化 CA：先翻归档、再定向搜旧帖，然后交材料。 */
class FakeCaProvider implements LLMProvider {
  calls = 0;
  chat(): Promise<LLMResponse> {
    this.calls++;
    const usage = { inputTokens: 1, outputTokens: 1 };
    if (this.calls === 1) {
      return Promise.resolve({
        content: [
          { type: 'tool_use', id: 'c1', name: 'search_archived_lifelines', input: { query: '薙刀' } },
          { type: 'tool_use', id: 'c2', name: 'search_posts', input: { query: '薙刀', author: HANDLE, sinceDate: '2026-04-01', untilDate: '2026-04-30' } },
        ],
        stopReason: 'tool_use', usage,
      });
    }
    return Promise.resolve({ content: [{ type: 'text', text: '三个月前她为漫展赶工过雷电将军的薙刀，通宵三天，成品发过图。' }], stopReason: 'end_turn', usage });
  }
}

async function run(): Promise<void> {
  // ---- parseSimDate：本地时区口径 ----
  ok(parseSimDate('2026-04-01') === new Date(2026, 3, 1).getTime(), 'parseSimDate 纯日期按本地时区零点');
  ok(parseSimDate('2026-04-01 14:30') === new Date(2026, 3, 1, 14, 30).getTime(), 'parseSimDate 带时分');
  ok(parseSimDate('三个月前') === undefined && parseSimDate(undefined) === undefined && parseSimDate('2026-4-1') === new Date(2026, 3, 1).getTime(), 'parseSimDate 非法输入返回 undefined、宽容单位数月日');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);

  const profile: NpcProfile = {
    userId: 9301, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: -20, morality: 10 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: UID, displayName: 'Aeri', profile }, tuning);
  e.auth = { token: 'tok', expiresAt: Date.now() + 3600_000 };

  // ---- store：归档生活线检索 ----
  store.upsertLifeLine(UID, {
    id: 'naginata', title: '赶工雷电将军的薙刀道具', status: '通宵三天做完，成品发九图反响很好，自己也满意。',
    startedAt: APRIL, updatedAt: APRIL + 3 * 86_400_000, visibility: 'public',
    archived: true, archivedAt: APRIL + 3 * 86_400_000, archiveSummary: '4 月为漫展赶工薙刀，通宵三天完成，发图反响好',
  });
  store.upsertLifeLine(UID, {
    id: 'ongoing', title: '备展中', status: '正在备展。', startedAt: NOW - 86_400_000, updatedAt: NOW, visibility: 'public',
  });
  store.upsertLifeLine('9999', {
    id: 'other-naginata', title: '别人的薙刀', status: '别人的记录。', startedAt: APRIL, updatedAt: APRIL,
    visibility: 'public', archived: true, archivedAt: APRIL, archiveSummary: '别人的薙刀线',
  });
  const hit = store.searchArchivedLifeLines(UID, '薙刀');
  ok(hit.length === 1 && hit[0]!.id === 'naginata', '归档检索按关键字命中（进行中的线不进结果）');
  ok(store.searchArchivedLifeLines(UID, '反响').length === 1, '归档检索命中 archiveSummary/status 字段');
  ok(store.searchArchivedLifeLines(UID, '').length === 1, '空关键字列出全部归档（仅本人）');
  ok(store.searchArchivedLifeLines(UID, '不存在的词').length === 0, '无命中返回空');
  ok(store.searchArchivedLifeLines(UID, '100%').length === 0, 'LIKE 通配符按字面转义');

  // ---- 组合执行器 ----
  const executor = createCaToolExecutor(fakeApi, store, UID, { timelineLimit: 30 });
  const names = executor.definitions.map((d) => d.name);
  ok(names.includes('search_archived_lifelines') && names.includes('search_user_interactions') && names.includes('search_posts'), '执行器定义含三个定向检索工具');
  ok(!names.includes('create_post') && !names.includes('like_post'), '写动作不进 CA 工具面');
  // 盲评原则（m5-real-usage-contract）：工具面不出现 npc/bot 词汇；公开资料查询走白名单、引擎字段剥除
  ok(names.every((n) => !/npc|bot/i.test(n)), '工具名不含 npc/bot（不向模型泄露「有 NPC」概念）');
  const toolCtx = { token: 'tok', adminToken: 'adm', userId: UID, handle: HANDLE };
  const profOut = toolResultText(await executor.execute('read_user_profile', { handle: 'someone' }, toolCtx));
  ok(profOut.includes('followerCount') && profOut.includes('someone'), 'read_user_profile 返回公开面字段');
  ok(!profOut.includes('drivingMode') && !profOut.includes('isBot') && !profOut.includes('pure_sim'), 'read_user_profile 白名单剥除引擎字段（drivingMode/isBot）');
  const archOut = toolResultText(await executor.execute('search_archived_lifelines', { query: '薙刀' }, toolCtx));
  ok(archOut.includes('通宵三天做完') && archOut.includes('4 月为漫展赶工薙刀'), '归档工具命中返回条目全文（含索引与叙述）');
  const archMiss = toolResultText(await executor.execute('search_archived_lifelines', { query: 'xyz' }, toolCtx));
  ok(archMiss.includes('note'), '归档工具无命中返回 note 优雅降级');

  // ---- 定向检索参数拼装（mock api 捕获）----
  const spOut = toolResultText(await executor.execute('search_posts', { query: '薙刀', author: HANDLE, sinceDate: '2026-04-01', untilDate: '2026-04-30 23:59' }, toolCtx));
  const spCall = calls.searchPosts![0] as { filter: { author?: string; from?: number; to?: number } };
  ok(spCall.filter.author === HANDLE, 'search_posts 传 author');
  ok(spCall.filter.from === new Date(2026, 3, 1).getTime() && spCall.filter.to === new Date(2026, 3, 30, 23, 59).getTime(), 'search_posts 日期串转模拟 ms（本地时区）');
  ok(spOut.includes('2026-04-05') && spOut.includes('薙刀开工'), 'search_posts 输出带年月日时间');
  await executor.execute('get_user_posts', { handle: HANDLE, sinceDate: '瞎写的' }, toolCtx);
  const upCall = calls.getUserPosts![0] as { range: Record<string, unknown> };
  ok(upCall.range.from === undefined && upCall.range.to === undefined, '非法日期串被容错跳过（不当成过滤条件）');
  const ixOut = toolResultText(await executor.execute('search_user_interactions', { handle: HANDLE, otherHandle: 'fan', query: '材料', sinceDate: '2026-04-01' }, toolCtx));
  const ixCall = calls.getUserInteractions![0] as { handle: string; other: string; filter: { q?: string; from?: number } };
  ok(ixCall.handle === HANDLE && ixCall.other === 'fan' && ixCall.filter.q === '材料' && ixCall.filter.from === new Date(2026, 3, 1).getTime(), 'search_user_interactions 双 handle + 关键字 + 日期全传');
  ok(ixOut.includes('inReplyTo') && ixOut.includes('薙刀开工'), '互动输出嵌被回复帖');

  // ---- 简报：两张索引卡 ----
  const briefing: CaBriefing = {
    entity: e, personaText: '人设X',
    live: { nowSim: NOW, selfPosts: [], lifeLines: store.listLifeLines(UID) },
    taskDetail: '@fan 回你："上次那把薙刀后来做完了吗"',
    loreIndex: [{ filename: 'world/coser圈.md', summary: '本世界 cos 圈生态一页速览' }],
    archivedLines: store.searchArchivedLifeLines(UID, ''),
  };
  const msg = buildCaUserMessage(tuning, briefing);
  ok(msg.includes('<lore_index>') && msg.includes('coser圈.md') && msg.includes('生态一页速览'), '简报含 lore 索引卡');
  ok(msg.includes('<archive_index>') && msg.includes('4 月为漫展赶工薙刀'), '简报含归档索引卡');
  ok(msg.includes('Retrieve what lies outside it') && msg.includes('last 48 in-world hours'), '分工说明交代去翻窗口之外（英文脚手架 + windowHours 回填）');
  const noCards = buildCaUserMessage(tuning, { ...briefing, loreIndex: [], archivedLines: [] });
  ok(!noCards.includes('<lore_index>') && !noCards.includes('<archive_index>'), '空索引卡不渲染空块');

  // ---- 对方档案材料段（真人玩家档案，m5-player-presence.md §2.3）：分层标注 + 无档不渲染 ----
  const withDossier = buildCaUserMessage(tuning, {
    ...briefing,
    counterpartDossier: {
      handle: 'realwu', name: '老吴', persona: '器材摄影师，接约拍',
      facts: [
        { text: '圈内小有名气', visibility: 'common' },
        { text: '三年前和 aeri 合作过一次外拍', visibility: 'insider' },
        { text: '其实是同人画手转行', visibility: 'private' },
      ],
    },
  });
  ok(withDossier.includes('<counterpart_dossier>') && withDossier.includes('老吴 (@realwu)'), '对方档案段渲染（昵称 (@handle)，无"真人/玩家"字样）');
  ok(!/真人|玩家/.test(withDossier.slice(withDossier.indexOf('<counterpart_dossier>'), withDossier.indexOf('</counterpart_dossier>') + 1)), '档案段不含"真人/玩家"标记（盲评）');
  ok(withDossier.includes('[common knowledge] 圈内小有名气'), 'common 层标注');
  ok(withDossier.includes('[known only to close acquaintances] 三年前和 aeri') && withDossier.includes('[private'), 'insider/private 层各带英文标注');
  ok(!noCards.includes('<counterpart_dossier>'), '无对方档案不渲染该段');

  // ---- 熟悉度→CA 材料加厚（#20）：分档效率引导 + 块有无 ----
  ok(/knows this person well/.test(familiaritySearchHint(0.7)), '熟悉度高档=深挖两人旧事');
  ok(/crossed paths/.test(familiaritySearchHint(0.4)), '熟悉度中档=查两人往来');
  ok(/Barely an acquaintance/.test(familiaritySearchHint(0.1)), '熟悉度低档=扫一眼');
  ok(/No established relationship/.test(familiaritySearchHint(0)), '陌生=一次互动检查即止');
  const withFam = buildCaUserMessage(tuning, { ...briefing, counterpartFamiliarity: 0.7 });
  ok(withFam.includes('<relationship>') && /knows this person well/.test(withFam), '熟悉度块渲染进简报');
  ok(!msg.includes('<relationship>'), '无熟悉度不渲染该块（顶层帖等满预算）');

  // ---- runContextAssembly：自装配索引卡 + agentic 循环跑通 ----
  const provider = new FakeCaProvider();
  const scheduler = new LLMScheduler();
  const auto: CaBriefing = {
    entity: e, personaText: '人设X',
    live: { nowSim: NOW, selfPosts: [], lifeLines: store.listLifeLines(UID) },
    taskDetail: '@fan 回你："上次那把薙刀后来做完了吗"',
  };
  const res = await runContextAssembly(provider, 'fake', scheduler, fakeApi, 'adm', tuning, store, auto);
  ok(res.material.includes('三个月前') && res.toolCalls === 2, `agentic 循环跑通（工具 ${res.toolCalls} 次），材料交付`);
  ok((calls.get as string[]).includes('/api/admin/lore'), 'lore 索引卡由 runContextAssembly 自取');
  ok((auto.archivedLines ?? []).length === 1 && auto.archivedLines![0]!.id === 'naginata', '归档索引由 store 自装配');

  // ---- CA 审计落库（gm_agent_log kind='ca'；调用方给 audit 才落）----
  const emitted: { kind: string; taskLabel?: string; summary?: string; detail?: string; simTime: number }[] = [];
  const fakeTrace = { emitAgentLog: (ev: (typeof emitted)[number]) => emitted.push(ev) } as unknown as TraceSink;
  const audited: CaBriefing = {
    entity: e, personaText: '人设X',
    live: { nowSim: NOW, selfPosts: [], lifeLines: store.listLifeLines(UID) },
    taskDetail: '@fan 回你："上次那把薙刀后来做完了吗"',
    loreIndex: [], archivedLines: [],
  };
  await runContextAssembly(new FakeCaProvider(), 'fake', scheduler, fakeApi, 'adm', tuning, store, audited, { trace: fakeTrace, simNow: NOW });
  ok(emitted.length === 1 && emitted[0]!.kind === 'ca' && emitted[0]!.taskLabel === `CA:@${HANDLE}` && emitted[0]!.simTime === NOW, 'CA 审计落 gm_agent_log kind=ca');
  const caDetail = JSON.parse(emitted[0]!.detail ?? '{}') as { material?: string; log?: unknown[]; task?: string };
  ok(
    typeof caDetail.material === 'string' && caDetail.material.includes('三个月前') &&
      Array.isArray(caDetail.log) && caDetail.log.length > 0 && typeof caDetail.task === 'string',
    'ca detail 含任务/材料/过程 log',
  );
  ok(emitted[0]!.summary?.includes('检索') === true, 'ca summary 含检索次数');

  store.close();
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
