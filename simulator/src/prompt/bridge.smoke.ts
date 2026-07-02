import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { buildPersonaPrompt } from './persona-prompt.js';
import { applyParamOps, upBridgeOptions, type ParamOp } from './up-bridge.js';

/**
 * 双向桥模块冒烟（纯本地）：
 *  下行桥——读 character.yaml(宏)/fewshot/全局分档/角色覆盖，按当前数值拼出完整 RP 提示词（非一句话）；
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
