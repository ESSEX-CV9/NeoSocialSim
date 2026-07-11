import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NarrativeEvent } from '@socialsim/shared';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { readNarrative, appendNarrativeEvents, narrativeEventsFor, readConcerns, writeConcerns } from '../state/lifeline-baseline.js';
import { buildLifeUserMessage } from './life.js';
import { loadTopicDossiers } from '../systems/sm/topic-dossier-files.js';
import { describeAgentPrompts } from '../prompt/agent-prompt-schema.js';
import { TopicLifecycle } from '../systems/topic-lifecycle.js';
import type { ApiClient } from '../api-client.js';
import type { LLMProvider, LLMResponse } from '../llm/types.js';
import {
  buildStorySystem,
  buildStoryUserMessage,
  createStoryExecutor,
  runStoryAgent,
  type StoryBriefing,
  type StoryExecutorDeps,
} from './story.js';

/**
 * 剧情 agent 冒烟（纯本地，fixture 现写现清，零 LLM）：
 *  A 提示词与简报（引导语/预埋标记/话题行/naming 纪律/schema 注册）；
 *  B 工具执行器（旁白落文件带 source 且不动作者事件/撞号后缀/create_topic 校验与双落点/adjust_topic 复活/同名拒建）；
 *  C runStoryAgent 全流程（scripted FakeProvider）；
 *  D TopicLifecycle 衰减（首轮基线/半衰/升阶/退潮/拉起新起点/时钟不动无写回）；
 *  E world_kv 读写。
 * 跑：npm run smoke:story -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'story-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const NOW = Date.parse('2026-07-10T12:00:00');
const H = 3_600_000;
const fmt = (ms: number): string => {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function run(): Promise<void> {
  // 既有作者旁白（断言 agent 写回不碰它）
  writeFileSync(path.join(worldDir, 'narrative.yaml'), [
    'events:',
    '  - id: expo',
    '    title: CP 展临近',
    '    text: 本市最大的同人展月底开幕。',
    `    startsAt: ${fmt(NOW - 48 * H)}`,
  ].join('\n'), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);

  console.log('A. 提示词与简报');
  const briefing: StoryBriefing = {
    guidance: '接下来一周给数码圈排点事',
    worldTitle: '潮汐',
    worldDesc: '现代中文互联网综合平台',
    narrative: [
      { id: 'expo', title: 'CP 展临近', text: '本市最大的同人展月底开幕。', startsAt: NOW - 48 * H },
      { id: 'leak', title: '预埋的爆料', text: '还没发生。', startsAt: NOW + 24 * H, source: 'agent' },
    ],
    topics: [
      { id: 3, title: '送测机风波', description: '厂商特调送测机被扒', heat: 0.6, stage: 'peak', tags: ['数码'], hasDossier: true },
      { id: 4, title: '旧梗', description: '', heat: 0.02, stage: 'retired', tags: [], hasDossier: false },
    ],
    characters: [
      { handle: 'benchlab_mai', displayName: '老麦', lines: [
        { title: '等某厂送测机', status: '发布会翻车后不知道还发不发。', visibility: 'public' },
        { title: '家里催相亲', status: '烦。', visibility: 'private' },
      ] },
    ],
    concerns: [
      { handle: 'benchlab_mai', entries: [
        { id: 'kuka', target: '库卡', title: '送测机还发不发', text: '发布会翻车后不知道对方还按不按约寄机器。', startedAt: NOW - 24 * H, updatedAt: NOW - 24 * H, status: 'open' },
        { id: 'old', target: '旧事', title: '早就过去了', text: '不提了。', startedAt: NOW - 240 * H, updatedAt: NOW - 200 * H, status: 'closed' },
      ] },
    ],
    loreIndex: [{ filename: 'platform.md', summary: '平台世界观' }],
    nowSim: NOW,
    sinceLastRunH: 12.5,
  };
  const sys = buildStorySystem({ contentLanguage: 'Chinese' });
  ok(sys.includes('<naming>') && sys.includes('星纬 Nova X9'), 'A1 系统提示词含点名纪律块与好例');
  ok(sys.includes('Chinese') && !sys.includes('{{contentLanguage}}'), 'A2 输出语言占位符已回填');
  const msg = buildStoryUserMessage(tuning, briefing);
  ok(msg.includes('接下来一周给数码圈排点事'), 'A3 引导语进用户消息');
  ok(msg.includes('scheduled') && msg.includes('by you'), 'A4 预埋与 agent 来源标记进旁白现状');
  ok(msg.includes('受众词=[数码]') && msg.includes('无档案'), 'A5 话题行带受众词与无档案标注');
  ok(msg.includes('（未公开）') && msg.includes('家里催相亲'), 'A6 角色近况含私密线（导演全知）');
  ok(msg.includes('距上次剧情运行已过 12.5 模拟小时'), 'A7 now 块带距上次运行');
  const schema = describeAgentPrompts();
  const storyCtx = schema.agents.find((a) => a.id === 'story');
  ok(!!storyCtx && storyCtx.blocks.some((b) => b.key === 'research.role'), 'A8 story 上下文注册进 schema（含研究助理块）');
  ok(!!storyCtx && storyCtx.tools.some((t) => t.name === 'request_research') && storyCtx.tools.length === 10, 'A9 工具面 10 件含 request_research 与心事两件');
  ok(msg.includes('<concerns_state>') && msg.includes('送测机还发不发') && msg.includes('另有 1 桩已了结') && !msg.includes('早就过去了'), 'A10 心事现状渲染（open 全文/closed 只计数）');
  const msgPlayers = buildStoryUserMessage(tuning, {
    ...briefing,
    players: [{ handle: 'realwu', profile: { name: '老吴', persona: '器材摄影师', facts: [{ text: '同人画手转行', visibility: 'private' }] } }],
  });
  ok(msgPlayers.includes('<notable_users>') && msgPlayers.includes('老吴 (@realwu)') && msgPlayers.includes('同人画手转行'), 'A11 平台人物志渲染（导演全知含 private）');
  ok(!/真人|玩家/.test(msgPlayers.slice(msgPlayers.indexOf('<notable_users>'), msgPlayers.indexOf('</notable_users>') + 1)), 'A11b 人物志不含"真人/玩家"字样');
  ok(!msg.includes('<notable_users>'), 'A11c 无玩家档案不渲染人物志');

  console.log('B. 工具执行器');
  const topicCalls: Array<{ kind: string; payload: unknown }> = [];
  const fakeApi = {
    adminCreateTopic: (_t: string, input: unknown) => { topicCalls.push({ kind: 'create', payload: input }); return Promise.resolve({ id: 7, stage: 'emerging' }); },
    adminUpdateTopic: (_t: string, id: number, fields: unknown) => { topicCalls.push({ kind: 'update', payload: { id, fields } }); return Promise.resolve({ heat: 0.8, stage: 'peak' }); },
  } as unknown as ApiClient;
  const applied: string[] = [];
  const deps: StoryExecutorDeps = {
    api: fakeApi,
    adminToken: 'admin',
    dataDir,
    worldId: WORLD,
    nowSim: NOW,
    topicsByTitle: new Map([
      ['送测机风波', { id: 3, stage: 'peak' }],
      ['旧梗', { id: 4, stage: 'retired' }],
    ]),
    knownHandles: new Set(['benchlab_mai']),
    research: (instruction) => Promise.resolve(`简报：关于「${instruction}」查到两条`),
    applied,
  };
  const exec = createStoryExecutor(deps, tuning);
  const ctx = { token: 'tok', adminToken: 'admin', userId: '', handle: '' };

  // B1 写旁白：落文件带 source、作者事件不动
  const r1 = JSON.parse(String(await exec.execute('add_narrative_event', {
    title: '星纬X9发布会翻车', text: '样张被扒出是单反拍的，全网热议。', startsAt: fmt(NOW - 2 * H),
  }, ctx))) as { ok: boolean; id: string };
  ok(r1.ok === true, 'B1 add_narrative_event 成功');
  let events = readNarrative(dataDir, WORLD);
  ok(events.length === 2 && events.some((e) => e.id === 'expo' && e.source === undefined), 'B2 作者事件原样保留（无 source）');
  const agentEv = events.find((e) => e.id === r1.id);
  ok(agentEv?.source === 'agent' && agentEv.title === '星纬X9发布会翻车', 'B3 agent 事件带 source 标记');
  // B4 预埋 + involves + 撞号后缀
  const r2 = JSON.parse(String(await exec.execute('add_narrative_event', {
    id: r1.id, title: '星纬X9发布会翻车', text: '官方回应了。', startsAt: fmt(NOW + 24 * H), involves: ['@benchlab_mai'],
  }, ctx))) as { ok: boolean; id: string };
  ok(r2.ok && r2.id !== r1.id, 'B4 撞号自动后缀');
  events = readNarrative(dataDir, WORLD);
  const future = events.find((e) => e.id === r2.id)!;
  ok(future.involves?.[0] === 'benchlab_mai', 'B5 involves 剥 @ 落盘');
  ok(narrativeEventsFor(events, 'benchlab_mai', NOW).every((e) => e.id !== r2.id), 'B6 预埋事件到点前对角色不可见');
  ok(!JSON.parse(String(await exec.execute('add_narrative_event', { title: 'x', text: 'y', startsAt: '不是时间' }, ctx))).ok, 'B7 startsAt 格式坏被拒');
  // B8-B11 create_topic 校验
  const goodTopic = {
    title: '星纬X9翻车', description: '发布会样张造假风波', heat: 0.7, audience: ['数码', '评测'],
    background: '星纬 Nova X9 发布会现场演示翻车。',
    angles: [{ name: '扒证据', desc: '对比样张 EXIF', weight: 2 }],
    viewpoints: [
      { name: '造假实锤党', desc: '认定官方造假，语气激烈。', weight: 2, stances: ['mock', 'attack'] },
      { name: '等回应党', desc: '让子弹飞一会儿。', stances: ['neutral'] },
    ],
    keywords: ['星纬', 'X9'],
  };
  ok(!JSON.parse(String(await exec.execute('create_topic', { ...goodTopic, audience: [] }, ctx))).ok, 'B8 受众词空被拒');
  ok(!JSON.parse(String(await exec.execute('create_topic', { ...goodTopic, viewpoints: [] }, ctx))).ok, 'B9 无看法被拒');
  ok(String(await exec.execute('create_topic', { ...goodTopic, viewpoints: [{ name: 'x', desc: 'y', stances: ['whatever'] }] }, ctx)).includes('error'), 'B10 非法态度词被拒');
  const rc = JSON.parse(String(await exec.execute('create_topic', goodTopic, ctx))) as { ok: boolean; id: number };
  ok(rc.ok && rc.id === 7, 'B11 create_topic 成功建表行');
  const created = topicCalls.find((c) => c.kind === 'create')?.payload as { tags: string[]; heat: number };
  ok(created.tags.join(',') === '数码,评测' && created.heat === 0.7, 'B12 受众词写进 topics.tags');
  const dossiers = loadTopicDossiers(dataDir, WORLD);
  const d = dossiers.find((x) => x.name === '星纬X9翻车');
  ok(!!d && d.dossier.lifespan === 'topical' && d.dossier.viewpoints?.length === 2 && d.dossier.audience?.join(',') === '数码,评测', 'B13 档案同步落盘（看法/受众词）');
  ok(d?.dossier.angles?.[0]?.weight === 2 && d.dossier.background === '星纬 Nova X9 发布会现场演示翻车。', 'B14 角度与背景入档');
  ok(!JSON.parse(String(await exec.execute('create_topic', goodTopic, ctx))).ok, 'B15 同名活跃话题拒重建（指路 adjust_topic）');
  // B16-B17 adjust_topic
  const ra = JSON.parse(String(await exec.execute('adjust_topic', { title: '旧梗', heat: 0.8, stage: 'peak' }, ctx))) as { ok: boolean; stage: string };
  ok(ra.ok && ra.stage === 'peak', 'B16 adjust_topic 复活 retired 话题');
  ok(!JSON.parse(String(await exec.execute('adjust_topic', { title: '不存在的' }, ctx))).ok, 'B17 未知话题被拒');
  // B18 research 转接
  ok(String(await exec.execute('request_research', { instruction: '查送测机风波' }, ctx)).includes('查送测机风波'), 'B18 request_research 回简报');
  ok(applied.length >= 4 && applied.some((a) => a.includes('预埋')), 'B19 applied 摘要累积（含预埋标注）');

  console.log('C. runStoryAgent 全流程');
  class FakeStoryProvider implements LLMProvider {
    calls = 0;
    chat(): Promise<LLMResponse> {
      this.calls++;
      const usage = { inputTokens: 1, outputTokens: 1 };
      if (this.calls === 1) {
        return Promise.resolve({
          content: [{ type: 'tool_use', id: 's1', name: 'add_narrative_event', input: { title: '全流程事件', text: '一段写满的叙述。', startsAt: fmt(NOW - H) } }],
          stopReason: 'tool_use', usage,
        });
      }
      return Promise.resolve({ content: [{ type: 'text', text: '排了一件事。' }], stopReason: 'end_turn', usage });
    }
  }
  const applied2: string[] = [];
  const res = await runStoryAgent(new FakeStoryProvider(), 'fake-model', tuning, briefing,
    { ...deps, applied: applied2 }, 'Chinese', 'tok');
  ok(res.summary === '排了一件事。' && res.applied.length === 1 && res.toolCalls === 1, 'C1 全流程跑通（summary/applied/toolCalls）');
  ok(readNarrative(dataDir, WORLD).some((e) => e.title === '全流程事件' && e.source === 'agent'), 'C2 全流程事件真落文件');
  ok(res.userMessage.includes('潮汐'), 'C3 结果带可回放的 userMessage');

  console.log('F. 心事档案');
  const HANDLE = 'benchlab_mai';
  // 作者手写基线（断言 agent 写入并存不覆盖）
  mkdirSync(path.join(worldDir, 'npcs', HANDLE), { recursive: true });
  writeFileSync(path.join(worldDir, 'npcs', HANDLE, 'concerns.yaml'), [
    'concerns:',
    '  - id: author-one',
    '    target: 妈妈',
    '    title: 家里在催相亲',
    '    text: 妈妈这周又打了两个电话，他烦但没跟任何网友提过。',
    `    startedAt: ${fmt(NOW - 72 * H)}`,
    '    status: open',
  ].join('\n'), 'utf-8');
  ok(!JSON.parse(String(await exec.execute('write_concern', { handle: 'nobody', target: 'x', title: 'y', text: 'z' }, ctx))).ok, 'F1 未被驱动的 handle 拒写');
  const w1 = JSON.parse(String(await exec.execute('write_concern', {
    handle: HANDLE, target: '库卡', targetHandle: '@kuka_pr', title: '送测机还发不发', text: '发布会翻车后拿不准对方还按不按约寄机器，问也不好问。',
  }, ctx))) as { ok: boolean; id: string };
  ok(w1.ok === true, 'F2 write_concern 落盘');
  let cs = readConcerns(dataDir, WORLD, HANDLE);
  ok(cs.length === 2 && cs.some((c) => c.id === 'author-one' && c.text.includes('两个电话')), 'F3 作者条目与 agent 条目并存互不覆盖');
  const mine = cs.find((c) => c.id === w1.id)!;
  ok(mine.target === '库卡' && mine.targetHandle === 'kuka_pr' && mine.status === 'open' && mine.startedAt === NOW, 'F4 字段落盘（targetHandle 剥 @/startedAt=now）');
  ok(!JSON.parse(String(await exec.execute('write_concern', { handle: HANDLE, id: '不存在', target: 'x', title: 'y', text: 'z' }, ctx))).ok, 'F5 更新不存在的 id 被拒');
  const w2 = JSON.parse(String(await exec.execute('write_concern', {
    handle: HANDLE, id: w1.id, target: '库卡', title: '送测机还发不发', text: '对方主动来消息说照寄，他松了口气但又怕测出问题不好写。',
  }, ctx))) as { ok: boolean; id: string };
  ok(w2.id === w1.id, 'F6 带 id 为更新不新建');
  cs = readConcerns(dataDir, WORLD, HANDLE);
  const upd = cs.find((c) => c.id === w1.id)!;
  ok(cs.length === 2 && upd.text.includes('松了口气') && upd.startedAt === NOW, 'F7 更新改文不改开始时间');
  ok(JSON.parse(String(await exec.execute('close_concern', { handle: HANDLE, id: w1.id }, ctx))).ok === true, 'F8 close_concern 成功');
  cs = readConcerns(dataDir, WORLD, HANDLE);
  ok(cs.find((c) => c.id === w1.id)?.status === 'closed', 'F9 了结落盘为 closed');
  // 消费端：open 进推演提示词、closed 不进
  const profile: NpcProfile = {
    userId: 9301, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: 0, morality: 0 }, interests: ['数码'], factions: ['数码'],
    chronotype: 'balanced', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const ent = reg.register({ userId: '9301', displayName: '老麦', profile }, tuning);
  const openOnly = readConcerns(dataDir, WORLD, HANDLE).filter((c) => c.status === 'open');
  const lifeMsg = buildLifeUserMessage(ent, tuning, {
    personaText: '数码测评博主', live: { nowSim: NOW, selfPosts: [], lifeLines: [] },
    archivedSummaries: [], narrative: [], concerns: openOnly, pendingIntents: [], reason: 'manual',
  }, NOW);
  ok(lifeMsg.includes('<concerns>') && lifeMsg.includes('家里在催相亲') && !lifeMsg.includes('送测机还发不发'), 'F10 推演输入只带 open 心事（closed 不进）');
  const lifeMsgNone = buildLifeUserMessage(ent, tuning, {
    personaText: '数码测评博主', live: { nowSim: NOW, selfPosts: [], lifeLines: [] },
    archivedSummaries: [], narrative: [], pendingIntents: [], reason: 'manual',
  }, NOW);
  ok(!lifeMsgNone.includes('<concerns>'), 'F11 无心事不渲染空块');
  ok(applied.some((a) => a.includes('记心事')) && applied.some((a) => a.includes('了结心事')), 'F12 心事操作进 applied 摘要');

  console.log('D. TopicLifecycle 衰减');
  // fake：一张内存话题表 + 与真 server 同构的 stage 打点
  const rows = new Map<number, { id: number; title: string; heat: number; stage: string; createdAt: number }>([
    [1, { id: 1, title: '热话题', heat: 0.8, stage: 'peak', createdAt: NOW - 30 * H }],
    [2, { id: 2, title: '新话题', heat: 0.5, stage: 'emerging', createdAt: NOW - 13 * H }],
    [3, { id: 3, title: '快没热度', heat: 0.06, stage: 'peak', createdAt: NOW - 100 * H }],
  ]);
  const lcApi = {
    getActiveTopics: () => Promise.resolve({ topics: [...rows.values()].filter((t) => t.stage !== 'retired') }),
    adminUpdateTopic: (_t: string, id: number, fields: { heat?: number; stage?: string }) => {
      const row = rows.get(id)!;
      if (fields.heat !== undefined) row.heat = fields.heat;
      if (fields.stage !== undefined) row.stage = fields.stage;
      return Promise.resolve(row);
    },
  } as unknown as ApiClient;
  const lc = new TopicLifecycle(tuning, store, lcApi, 'admin');
  ok((await lc.settle(NOW)) === 0, 'D1 首轮只立基线不结算');
  const halfLife = 36; // 与 defaults topicLifecycle.halfLifeSimHours 一致
  let touched = await lc.settle(NOW + halfLife * H);
  ok(Math.abs(rows.get(1)!.heat - 0.4) < 0.01, 'D2 一个半衰期热度减半');
  ok(rows.get(2)!.stage === 'peak', 'D3 emerging 建立超过爬升时长自动升 peak');
  ok(rows.get(3)!.stage === 'retired' && rows.get(3)!.heat < 0.05, 'D4 热度低于阈值自动退潮');
  ok(touched === 3, 'D5 三条都动了');
  // 拉起后为新起点：模拟 agent 把话题 1 拨回 0.8，再过一个半衰期应从 0.8 衰
  rows.get(1)!.heat = 0.8;
  await lc.settle(NOW + 2 * halfLife * H);
  ok(Math.abs(rows.get(1)!.heat - 0.4) < 0.01, 'D6 agent 拉起的热度是衰减新起点');
  touched = await lc.settle(NOW + 2 * halfLife * H);
  ok(touched === 0, 'D7 模拟时间不走则无写回（时钟暂停衰减停）');

  console.log('E. world_kv');
  store.setWorldKv('smoke.key', '42');
  ok(store.getWorldKv('smoke.key') === '42' && store.getWorldKv('没有的') === null, 'E1 世界级键值读写');
  ok(Number(store.getWorldKv('topicLifecycle.lastDecayAtSim')) === NOW + 2 * halfLife * H, 'E2 衰减水位持久化');

  // 收尾：fixture 现写现清（先关库释放 Windows 文件锁）
  store.close();
  rmSync(worldDir, { recursive: true, force: true });

  console.log(`\nstory smoke: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
