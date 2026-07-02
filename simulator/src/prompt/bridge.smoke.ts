import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { buildPersonaPrompt } from './persona-prompt.js';
import { applyParamOps, upBridgeOptions, type ParamOp } from './up-bridge.js';

/**
 * 双向桥模块冒烟（纯本地）：
 *  下行桥——读 character.yaml(宏)/fewshot/全局分档/角色覆盖，按当前数值拼出完整 RP 提示词（非一句话）；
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
  writeFileSync(path.join(npcDir, 'fewshot.yaml'),
    '- genre: 日常\n  examples:\n    - 凌晨四点修图，外卖凉了。\n    - 谢谢摄影 {{摄影师}}，这套光绝了。\n', 'utf-8');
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
  ok(prompt.sections.some((s) => s.title === '基础人设') && prompt.sections.some((s) => s.title === '示例帖') && prompt.sections.some((s) => s.title === '任务'), '提示词含基础人设/示例帖/任务分块');
  const bandSection = prompt.sections.find((s) => s.source.startsWith('persona 分档'));
  ok(!!bandSection && bandSection.text.length > 15, '命中档是写满的模块、非一句话空壳');
  ok(prompt.system.length > 200, `提示词成段非一句话（${prompt.system.length} 字）`);
  // 新模型：标题=中文显示名·档名（不再是「当下状态·valence」这类英文键）；三字段拼一行；结构化例帖带体裁与场景，宏展开。
  ok(prompt.sections.some((s) => s.title === '心情·上头'), '分块标题用中文显示名·档名（心情·上头）');
  ok(!prompt.system.includes('valence'), '提示词正文不再出现英文引擎键');
  const ovSection = prompt.sections.find((s) => s.title === '心情·上头');
  ok(!!ovSection && ovSection.text.includes('语气：高亢') && ovSection.text.includes('爱聊：本命角色') && ovSection.text.includes('底线：不发丧话'), '语气/爱聊/底线三字段进模块');
  const exSection = prompt.sections.find((s) => s.title === '示例帖');
  ok(!!exSection && exSection.text.includes('（回复｜粉丝夸新图）') && exSection.text.includes('@KIRA_studio 拍的谁懂'), '结构化例帖带体裁与场景、宏在场景与内容中都展开');

  // ---- 关系下行桥（三层落点顺位：指定对象 → 任何人 → 全局）----
  const target = { userId: '8001', handle: 'kira_photo', displayName: 'KIRA' };
  // 无对象：不出现关系块。
  ok(!prompt.sections.some((s) => s.source.startsWith('rel 分档')), '顶层帖（无对象）不带关系块');
  // 有对象、无边（好感=0 中性）→ 命中全局「点头之交」档。
  const p1 = buildPersonaPrompt(dataDir, WORLD, e, '回复 @kira_photo 的帖', tuning, target);
  const rel1 = p1.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel1 && rel1.title === '对KIRA（@kira_photo）·点头之交' && rel1.source.includes('层=全局'), `无关系边→全局通用档（${rel1?.title}）`);
  // 好感 65 + 角色层「任何人」覆盖 → 命中角色层。
  e.relationships.set('8001', { affinity: 65, salience: 0.5, lastInteractedAt: 0 });
  const ovNow = JSON.parse(readFileSync(path.join(worldDir, 'persona-overrides.json'), 'utf-8'));
  ovNow[HANDLE].rel = { affinity: [{ min: 50, max: 80, name: '熟人', behavior: '【角色层】对处得来的人不设防，爱开玩笑，主动分享。', tone: '松弛' }] };
  writeFileSync(path.join(worldDir, 'persona-overrides.json'), JSON.stringify(ovNow), 'utf-8');
  const p2 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel2 = p2.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel2 && rel2.text.includes('【角色层】') && rel2.source.includes('层=任何人'), '角色层「任何人」盖过全局');
  // 对方专属档（npcs/<handle>/relations/<对方>.json）→ 最高优先，且带结构化例帖进 few-shot。
  mkdirSync(path.join(npcDir, 'relations'), { recursive: true });
  writeFileSync(path.join(npcDir, 'relations', 'kira_photo.json'), JSON.stringify({
    affinity: [{ min: 40, max: 100, name: '老搭档', behavior: '【专属】公事公办里带熟稔，谢图必带 tag，吐槽只吐拍摄当天的辛苦不吐人。',
      examples: [{ genre: '帖子', ctx: '成片发布例行谢摄影', text: '这组的光全靠 {{摄影师}} 扛灯追我跑，鞠躬' }] }],
  }), 'utf-8');
  const p3 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel3 = p3.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel3 && rel3.title === '对KIRA（@kira_photo）·老搭档' && rel3.source.includes('层=指定对象'), '指定对象专属档最高优先');
  ok(p3.sections.find((s) => s.title === '示例帖')!.text.includes('（帖子｜成片发布例行谢摄影）'), '专属档的结构化例帖进 few-shot（宏展开）');
  // 专属档缺口回落：好感拽到 -70（专属档只覆盖 40..100）→ 回落全局「宿敌」。
  e.relationships.set('8001', { affinity: -70, salience: 0.5, lastInteractedAt: 0 });
  const p4 = buildPersonaPrompt(dataDir, WORLD, e, '回复', tuning, target);
  const rel4 = p4.sections.find((s) => s.source.startsWith('rel 分档'));
  ok(!!rel4 && rel4.title.includes('宿敌') && rel4.source.includes('层=全局'), '专属档缺口按顺位回落（-70→全局宿敌）');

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
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
