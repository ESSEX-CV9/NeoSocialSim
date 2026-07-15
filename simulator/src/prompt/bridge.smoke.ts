import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { buildPersonaPrompt, renderExamplesBlock, type RpPrompt } from './persona-prompt.js';
import type { PromptLiveContext } from './live-context.js';
import { applyParamOps, upBridgeOptions, type ParamOp } from './up-bridge.js';

/**
 * 双向桥模块冒烟（纯本地）：
 *  下行桥——读 character.yaml(宏)/fewshot/全局分档/角色覆盖，按当前数值拼出完整 RP 提示词（非一句话）；
 *  近期窗口必给块——自我时间线/近身事件/串上文/当下语境按 live 参数进提示词（含窗口过滤）；
 *  例帖库——全量分组渲染（本次体裁组在前、band 例帖并组、examplesCharCap 安全闸、json 优先于旧 yaml）；
 *  关系下行桥——有对象动作按 指定对象→任何人→全局 三层取材（层内值命中、缺口回落）；
 *  上行桥——把粗粒度操作（增量/状态档）按幅度梯子/状态档翻成数值，拒非 llmAdjustable 参数、夹取。
 * 跑：npm run smoke:bridge -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'bridge-smoke';
const HANDLE = 'aeri_test';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

try {
  // —— fixture：character.yaml（含 {{摄影师}} 宏）+ macros + fewshot + 角色覆盖 ——
  writeFileSync(path.join(npcDir, 'character.yaml'),
    '人格特质:\n  - 顶流 coser，毒舌但营业在线\n说话方式: |\n  自称我，发图必谢摄影 {{摄影师}}。\n', 'utf-8');
  writeFileSync(path.join(npcDir, 'macros.json'), JSON.stringify({ 摄影师: '@KIRA_studio' }), 'utf-8');
  const dailyLines = Array.from({ length: 20 }, (_, i) => `    - 修图日常第${i + 1}条，外卖又凉了。`).join('\n');
  writeFileSync(path.join(npcDir, 'fewshot.yaml'),
    `- genre: 帖子\n  ctx: 日常\n  examples:\n    - 谢谢摄影 {{摄影师}}，这套光绝了。\n${dailyLines}\n- genre: 回复\n  ctx: 回粉丝\n  examples:\n    - 会出的会出的（回复体裁基础库）。\n`, 'utf-8');
  // 角色覆盖：valence 高位档写专属刻画（应盖过全局默认）；带档名/三字段/结构化例帖验证新模型。
  writeFileSync(path.join(worldDir, 'persona-overrides.json'), JSON.stringify({
    [HANDLE]: { mood: { valence: [{
      min: 50, name: '上头',
      behavior: '【本角色覆盖】超开心，疯狂安利本命，话痨刷屏。',
      tone: '高亢', topics: '本命角色', taboo: '不发丧话',
      examples: [{ genre: '回复', ctx: '粉丝夸新图', text: '啊啊啊你也觉得！{{摄影师}} 拍的谁懂！' }],
    }] } },
  }), 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);

  const profile: NpcProfile = {
    userId: 7001, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: -60, morality: -20 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: '7001', displayName: 'Aeri', profile }, tuning);
  e.mood.valence = 70; // 命中覆盖的 valence 高位档
  e.mood.confidence = 80;

  // ---- 下行桥 ----
  const prompt = buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning);
  ok(prompt.system.includes('@KIRA_studio'), '基础人设的 {{宏}} 被展开（@KIRA_studio）');
  ok(prompt.system.includes('随性'), 'alignment 混乱档（lawfulness=-60）的完整行为指导进了提示词');
  ok(prompt.system.includes('【本角色覆盖】'), 'valence 高位档用了角色覆盖、盖过全局默认');
  ok(prompt.sections.some((s) => s.title === '基础人设') && prompt.sections.some((s) => s.title === '例帖库') && prompt.sections.some((s) => s.title === '任务'), '提示词含基础人设/例帖库/任务分块');
  ok(prompt.system.includes('<identity>') && prompt.system.includes('<output_rules>'), '身份包裹与输出规则块进系统提示词');
  ok(prompt.system.includes('idiomatic Chinese') && !prompt.system.includes('{{contentLanguage}}'), '输出语言占位符按世界默认回填（Chinese）');
  const bandSection = prompt.sections.find((s) => s.source.startsWith('persona 分档'));
  ok(!!bandSection && bandSection.text.length > 15, '命中档是写满的模块、非一句话空壳');
  ok(prompt.system.length > 200, `提示词成段非一句话（${prompt.system.length} 字）`);
  // 新模型：标题=中文显示名·档名（不再是「当下状态·valence」这类英文键）；三字段拼一行；结构化例帖带体裁与场景，宏展开。
  ok(prompt.sections.some((s) => s.title === '心情·上头'), '分块标题用中文显示名·档名（心情·上头）');
  ok(!prompt.system.includes('valence'), '提示词正文不再出现英文引擎键');
  const ovSection = prompt.sections.find((s) => s.title === '心情·上头');
  ok(!!ovSection && ovSection.text.includes('语气：高亢') && ovSection.text.includes('爱聊：本命角色') && ovSection.text.includes('底线：不发丧话'), '语气/爱聊/底线三字段进模块');
  // ---- 例帖库全量分组渲染（设计 m5-agent-prompt-defaults §3.2，取代抽样）----
  const exText = (p: RpPrompt): string => p.sections.find((s) => s.title === '例帖库')?.text ?? '';
  const exPost = exText(prompt);
  ok(exPost.includes('<post_examples>') && exPost.includes('<reply_examples>'), '例帖库全量进提示词（帖子/回复组都在，不再按体裁过滤）');
  ok(exPost.indexOf('<post_examples>') < exPost.indexOf('<reply_examples>'), '体裁=帖子时帖子组排最前');
  ok((exPost.match(/<example /g) ?? []).length === 23, `作者库全量渲染（21 帖 + 1 回复 + 1 命中档回复 = ${(exPost.match(/<example /g) ?? []).length} 条）`);
  ok(exPost.includes('scene="日常"') && exPost.includes('谢谢摄影 @KIRA_studio'), '例帖行带场景属性、宏展开');
  const pGenre = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, undefined, { genre: '回复' });
  const exReply = exText(pGenre);
  ok(exReply.indexOf('<reply_examples>') < exReply.indexOf('<post_examples>'), '体裁=回复时回复组排最前');
  ok(exReply.includes('scene="粉丝夸新图"') && exReply.includes('@KIRA_studio 拍的谁懂'), '命中档例帖并入对应体裁组（宏展开）');
  ok(exText(buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning)) === exPost, '全量渲染确定性：同输入两次组装逐字节一致');
  const capped = renderExamplesBlock(
    [{ genre: '帖子', scene: 's', examples: ['aaaa', 'bbbb'] }, { genre: '回复', scene: 'r', examples: ['cccc'] }],
    [], '帖子', {}, 120,
  );
  ok(!capped.text.includes('cccc') && capped.text.includes('aaaa') && capped.text.includes('bbbb'), 'examplesCharCap 超闸先裁非当前体裁组、当前组保全');

  // ---- 近期窗口必给块（设计 m5-context-assembly §3.1）----
  const NOW = 1_700_000_000_000;
  e.recentEvents.push(
    { kind: 'reply_received', simTime: NOW - 3_600_000, description: '@bob 回复了你：「薙刀做完了吗」（语气：中性）', fromUserId: '9001', fromHandle: 'bob', postId: '77' },
    { kind: 'like_received', simTime: NOW - 100 * 3_600_000, description: '@old 赞了你那条「陈年旧帖」', fromUserId: '9002', fromHandle: 'old' },
  );
  const live: PromptLiveContext = {
    nowSim: NOW,
    selfPosts: [
      { id: '70', text: '薙刀开工！泡沫板切完形了', simTime: NOW - 40 * 3_600_000, likeCount: 3, replyCount: 1, isReply: false },
      { id: '75', text: '打磨中，进度比计划慢半天', simTime: NOW - 5 * 3_600_000, likeCount: 8, replyCount: 2, isReply: false },
    ],
    threadPath: [
      { id: '77', authorHandle: 'bob', authorName: 'Bob', text: '薙刀做完了吗', isSelf: false, simTime: NOW - 3_600_000 },
    ],
    selfInThread: [{ id: '78', text: '快了快了别催', isSelf: true, simTime: NOW - 1_800_000 }],
  };
  const pl = buildPersonaPrompt(dataDir, WORLD, e, '回复 @bob', tuning, undefined, { live, genre: '回复' });
  ok(pl.sections.some((s) => s.title === '你最近发过的') && pl.system.includes('薙刀开工'), '自我时间线块进提示词（带内容）');
  ok(pl.sections.find((s) => s.title === '最近发生在你身上的')?.text.includes('@bob 回复了你') === true, '近身事件块进提示词（带原文）');
  ok(!pl.system.includes('陈年旧帖'), '窗口外（超 48 模拟小时）的近身事件被滤掉');
  ok(pl.sections.some((s) => s.title === '这串对话的来龙去脉') && pl.system.includes('快了快了别催'), '串上文块含路径与自己在串里的发言');
  ok(pl.system.includes('[post 70]') && pl.system.includes('[post 77]'), '自我时间线与串上文带 [post N] 标注（回合工具凭它指认对象）');
  ok(pl.sections.find((s) => s.title === '最近发生在你身上的')?.text.includes('[post 77]') === true, '带 postId 的近身事件渲染 [post N]');
  ok(pl.sections.some((s) => s.title === '当下'), '当下语境块进提示词（模拟时间+活动状态）');
  ok(!prompt.sections.some((s) => s.title === '当下'), '不传 live 不出近期窗口块');
  e.recentEvents.length = 0;

  // ---- 生活线块与私密相关性门控（设计 m5-context-assembly §7.2/§7.3）----
  const lifeLive: PromptLiveContext = {
    nowSim: NOW, selfPosts: [],
    lifeLines: [
      { id: 'nag', title: '赶工雷电将军的薙刀道具', status: '上腻子打磨中，进度慢半天，打算做完发九图。', startedAt: NOW - 40 * 3_600_000, updatedAt: NOW - 3_600_000, visibility: 'public' },
      { id: 'fam', title: '家里在催相亲', status: '妈妈这周又打了两个电话，烦但没跟任何网友提过。', startedAt: NOW - 100 * 3_600_000, updatedAt: NOW - 3_600_000, visibility: 'private' },
    ],
  };
  const lifeText = (p: RpPrompt): string => p.sections.find((s) => s.title === '你最近的日子')?.text ?? '';
  const pf1 = buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning, undefined, { live: lifeLive });
  ok(lifeText(pf1).includes('薙刀') && !lifeText(pf1).includes('相亲'), '公开条目进生活线块、私密默认不进');
  ok(!pf1.system.includes('秘密') && !pf1.system.includes('私密'), '生活线块不出现"秘密/私密"字样（隔离靠不进上下文，不靠叮嘱）');
  const pf2 = buildPersonaPrompt(dataDir, WORLD, e, '回复这条：「相亲那事你考虑得怎么样了」', tuning, undefined, { live: lifeLive });
  ok(lifeText(pf2).includes('相亲'), '任务触到私密条目（词面重叠）→ 门控放行');
  const lifeLive3: PromptLiveContext = { ...lifeLive, lifeLines: lifeLive.lifeLines!.map((l) => (l.id === 'fam' ? { ...l, affectsMood: true } : l)) };
  const pf3 = buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning, undefined, { live: lifeLive3 });
  ok(lifeText(pf3).includes('相亲'), '推演标"正影响情绪"→ 门控放行');

  // ---- 关系下行桥（三层落点顺位：指定对象 → 任何人 → 全局）----
  const target = { userId: '8001', handle: 'kira_photo', displayName: 'KIRA' };
  // 无对象：不出现关系块。
  ok(!prompt.sections.some((s) => s.source.startsWith('rel 分档')), '顶层帖（无对象）不带关系块');
  // 有对象、无边（好感=0 中性）→ 命中全局「点头之交」档。
  const p1 = buildPersonaPrompt(dataDir, WORLD, e, '回复 @kira_photo 的帖', tuning, target);
  const rel1 = p1.sections.find((s) => s.source.startsWith('rel 分档 对某人好感'));
  ok(!!rel1 && rel1.title === '对KIRA（@kira_photo）·点头之交' && rel1.source.includes('层=全局'), `无关系边→全局通用档（${rel1?.title}）`);
  // 熟悉度维度（关系两面）：无边=0 → 全局「陌生人」档，与好感块并存。
  const sal1 = p1.sections.find((s) => s.source.startsWith('rel 分档 对某人熟悉度'));
  ok(!!sal1 && sal1.title === '对KIRA（@kira_photo）·陌生人' && sal1.source.includes('层=全局'), `无关系边→熟悉度 0 命中「陌生人」（${sal1?.title}）`);
  ok(p1.sections.filter((s) => s.source.startsWith('rel 分档')).length === 2, '好感与熟悉度两块并存（关系两面）');
  // 好感 65、熟悉度 0.5 + 角色层「任何人」覆盖 → 好感命中角色层；熟悉度无角色层回落全局「常打交道」。
  e.relationships.set('8001', { affinity: 65, salience: 0.5, lastInteractedAt: 0 });
  const ovNow = JSON.parse(readFileSync(path.join(worldDir, 'persona-overrides.json'), 'utf-8'));
  ovNow[HANDLE].rel = { affinity: [{ min: 50, max: 80, name: '熟人', behavior: '【角色层】对处得来的人不设防，爱开玩笑，主动分享。', tone: '松弛' }] };
  writeFileSync(path.join(worldDir, 'persona-overrides.json'), JSON.stringify(ovNow), 'utf-8');
  const p2 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel2 = p2.sections.find((s) => s.source.startsWith('rel 分档 对某人好感'));
  ok(!!rel2 && rel2.text.includes('【角色层】') && rel2.source.includes('层=任何人'), '角色层「任何人」盖过全局');
  const sal2 = p2.sections.find((s) => s.source.startsWith('rel 分档 对某人熟悉度'));
  ok(!!sal2 && sal2.title.includes('常打交道') && sal2.source.includes('值 0.50'), `熟悉度 0.5→「常打交道」（源含两位小数值：${sal2?.source}）`);
  // 对方专属档（npcs/<handle>/relations/<对方>.json）→ 最高优先，且带结构化例帖进 few-shot。
  mkdirSync(path.join(npcDir, 'relations'), { recursive: true });
  writeFileSync(path.join(npcDir, 'relations', 'kira_photo.json'), JSON.stringify({
    affinity: [{ min: 40, max: 100, name: '老搭档', behavior: '【专属】公事公办里带熟稔，谢图必带 tag，吐槽只吐拍摄当天的辛苦不吐人。',
      examples: [{ genre: '帖子', ctx: '成片发布例行谢摄影', text: '这组的光全靠 {{摄影师}} 扛灯追我跑，鞠躬' }] }],
  }), 'utf-8');
  const p3 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel3 = p3.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel3 && rel3.title === '对KIRA（@kira_photo）·老搭档' && rel3.source.includes('层=指定对象'), '指定对象专属档最高优先');
  ok(p3.sections.find((s) => s.title === '例帖库')!.text.includes('scene="成片发布例行谢摄影"'), '专属档的结构化例帖进 few-shot（宏展开）');
  // 专属档缺口回落：好感拽到 -70（专属档只覆盖 40..100）→ 回落全局「宿敌」。
  e.relationships.set('8001', { affinity: -70, salience: 0.5, lastInteractedAt: 0 });
  const p4 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel4 = p4.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel4 && rel4.title.includes('宿敌') && rel4.source.includes('层=全局'), '专属档缺口按顺位回落（-70→全局宿敌）');

  // ---- fewshot.json 优先于旧 yaml（迁移读取路径）----
  writeFileSync(path.join(npcDir, 'fewshot.json'), JSON.stringify([
    { genre: '帖子', scene: 'json场景', examples: ['来自 json 的例子'] },
  ]), 'utf-8');
  const pJson = buildPersonaPrompt(dataDir, WORLD, e, '发帖', tuning);
  ok(exText(pJson).includes('scene="json场景"') && !exText(pJson).includes('修图日常'), 'fewshot.json 存在时优先、旧 yaml 不再读');

  // ---- 上行桥 ----
  // 增量：valence 中幅下降（幅度梯子 中=18）→ 70-18=52。
  const r1 = applyParamOps(e, [{ param: 'valence', kind: 'delta', level: '中', direction: 'down' }], tuning);
  ok(r1.applied.length === 1 && Math.abs(e.mood.valence! - 52) < 0.01, `增量：valence 中幅下降 70→52 (${e.mood.valence})`);

  // 状态档：confidence 扫地（状态档 扫地=5）→ 5。
  const r2 = applyParamOps(e, [{ param: 'confidence', kind: 'state', anchor: '扫地' }], tuning);
  ok(r2.applied.length === 1 && Math.abs(e.mood.confidence! - 5) < 0.01, `状态档：confidence 扫地→5 (${e.mood.confidence})`);

  // 拒绝：energy 未标 llmAdjustable → 拒。
  const r3 = applyParamOps(e, [{ param: 'energy', kind: 'delta', level: '中', direction: 'up' }], tuning);
  ok(r3.applied.length === 0 && r3.rejected.some((x) => x.param === 'energy'), '拒绝调非 llmAdjustable 参数（energy）');

  // 拒绝：未知参数 / 未知档。
  const r4 = applyParamOps(e, [
    { param: '不存在', kind: 'delta', level: '中', direction: 'up' },
    { param: 'valence', kind: 'delta', level: '巨', direction: 'up' },
  ], tuning);
  ok(r4.rejected.length === 2, '拒绝未知参数与未知幅度档');

  // 夹取：valence 连续大幅下降不破下界 -100。
  const ops: ParamOp[] = Array.from({ length: 10 }, () => ({ param: 'valence', kind: 'delta', level: '大', direction: 'down' }));
  applyParamOps(e, ops, tuning);
  ok(e.mood.valence! >= -100, `范围夹取：valence 不破下界 (${e.mood.valence})`);

  // 操作闭集：llmAdjustable 的累积参数才开放（valence/volatility/confidence），energy/boredom 不在。
  const opts = upBridgeOptions(tuning);
  const names = opts.map((o) => o.param);
  ok(names.includes('valence') && names.includes('confidence') && !names.includes('energy'), `操作闭集只含 llmAdjustable 参数（${names.join(',')}）`);
  ok(opts.find((o) => o.param === 'valence')?.levels.includes('中') === true, 'valence 开放「中」幅度档');

  // ---- 枚举参数下行桥（docs/m5-enum-params.md §6）：命中值注入作者段、没写的值静默 ----
  writeFileSync(path.join(worldDir, 'params.json'), JSON.stringify({
    params: { 当前着装: { kind: 'enum', values: ['常服', '浴衣'], baseline: '常服', llmAdjustable: true } },
  }), 'utf-8');
  writeFileSync(path.join(worldDir, 'persona-overrides.json'), JSON.stringify({
    [HANDLE]: { mood: { 当前着装: [{ value: '浴衣', name: '泡汤中', behavior: '你现在穿着温泉浴衣，提到自己形象时照此描述。' }] } },
  }), 'utf-8');
  const tuningE = new TuningService(dataDir);
  tuningE.load(WORLD);
  const eE = new EntityRegistry().register({ userId: '7001', displayName: 'Aeri', profile }, tuningE);
  eE.vars['当前着装'] = '浴衣';
  const pE = buildPersonaPrompt(dataDir, WORLD, eE, '发一条顶层帖', tuningE);
  const enumSec = pE.sections.find((s) => s.source.startsWith('persona 分档 enum.'));
  ok(!!enumSec && enumSec.title === '当前着装·泡汤中' && enumSec.text.includes('温泉浴衣'), '枚举命中值的作者段进人设卡（标题=显示名·档名）');
  eE.vars['当前着装'] = '常服';
  const pE2 = buildPersonaPrompt(dataDir, WORLD, eE, '发一条顶层帖', tuningE);
  ok(!pE2.sections.some((s) => s.source.startsWith('persona 分档 enum.')), '没写提示词段的值命中时静默不注入');
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
