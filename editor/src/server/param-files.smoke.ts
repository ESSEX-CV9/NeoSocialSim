import path from 'node:path';
import { rmSync, existsSync, mkdirSync } from 'node:fs';
import {
  readVariables,
  writeWorldVariable,
  deleteWorldVariable,
  writeVariablesExtra,
  readNpcVariables,
  writeNpcVariables,
} from './variable-files.js';
import { readRelations, writeRelation } from './persona-files.js';
import { readNarrative, writeNarrative } from './narrative-files.js';
import { readNpcDoc, writeNpcDoc, isNpcDoc } from './npc-rp-files.js';
import { readLlmPolicy, writeLlmPolicy } from './llm-policy-files.js';
import { readGmFile, writeGmFile } from './gm-files.js';
import { readAuraFile, writeAuraFile } from './aura-files.js';
import { readPlayerFile, writePlayerFile, listPlayerHandles } from './player-files.js';
import { readAmbientNameLists, writeAmbientNameLists } from './ambient-files.js';
import { TUTORIAL_FOR_CHECK } from '../renderer/state/tutorial.js';

/**
 * 编辑器后端文件层冒烟（纯本地）：变量面板读写 + 服务端落盘校验（撞名/枚举/公式作用域/世界级重写/角色文件）
 * + 关系档读写 + 旁白文件读写（校验/规范化落盘/往返）+ 生活线基线文档（lifeline.yaml 原文读写）
 * + 自动导演配置（gm.json 读写与规范化）等。
 * 跑：npm run smoke:files -w @socialsim/editor
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
async function throws(fn: () => Promise<unknown>, part: string, msg: string): Promise<void> {
  try {
    await fn();
    ok(false, `${msg}（未抛错）`);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    ok(m.includes(part), `${msg}（${m}）`);
  }
}

const dataDir = path.resolve(process.cwd(), '..', 'data');
const WORLD = 'param-files-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });

async function run(): Promise<void> {
  // ---- 变量面板：读两层 + 写世界卡 ----
  const v0 = await readVariables(dataDir, WORLD);
  ok('valence' in v0.global && Object.keys(v0.global).length === 17 && Object.keys(v0.world).length === 0, '读变量面板：全局出厂 17 张（_extra.json 不计卡）、世界层为空');

  const card = { displayName: '恰饭压力', range: [0, 100], kind: 'cumulative', baseline: '20', decay: { mode: 'none' }, formula: '8 + (100 - {精力}) * 0.05', llmAdjustable: true } as never;
  const v1 = await writeWorldVariable(dataDir, WORLD, 'sponsorPressure', card);
  ok('sponsorPressure' in v1.world && v1.world.sponsorPressure?.key === 'sponsorPressure', '写世界卡（公式引用出厂数值卡 {精力} 通过校验、文件名回填 key）');

  await throws(() => writeWorldVariable(dataDir, WORLD, '有 空格', {} as never), '合法标识符', '拒绝非法稳定键');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'kindBad', { kind: 'foo' } as never), '类型只能是', '拒绝未知类型');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'x2', { kind: 'cumulative', displayName: '心情' } as never), '相撞', '拒绝显示名撞出厂卡显示名');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'x3', { kind: 'cumulative', displayName: '自我评价' } as never), '相撞', '拒绝显示名撞性格细项');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'refBad', { kind: 'cumulative', displayName: '压力2', formula: '{精立} * 2' } as never), '未知引用', '拒绝公式未知引用（{精立}）');

  // ---- 文本档校验（§三/§四）----
  const ev1 = await writeWorldVariable(dataDir, WORLD, 'currentOutfit', {
    displayName: '当前着装', kind: 'enum', values: ['常服', '浴衣'], baseline: '常服', llmAdjustable: true, updateHint: '换场合才更新',
  } as never);
  ok('currentOutfit' in ev1.world, '写文本档变量（候选值+初始值+更新规则）');
  const evOpen = await writeWorldVariable(dataDir, WORLD, 'openState', { displayName: '开放近况', kind: 'enum', values: [] } as never);
  ok('openState' in evOpen.world, '无候选值的文本变量合法（开放文本 = 自动自由填）');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'enumBad2', { displayName: '坏枚举二', kind: 'enum', values: ['a', 'a'] } as never), '重复', '拒绝候选值重复');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'enumBad3', { displayName: '坏枚举三', kind: 'enum', values: ['a'], baseline: 'b' } as never), '不在候选集', '拒绝初始值不在候选集');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'enumBad4', { displayName: '坏枚举四', kind: 'enum', values: ['a'], formula: '1' } as never), '不支持', '拒绝文本档带数值专属字段');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'refEnum', { kind: 'cumulative', displayName: '引枚举', formula: '{当前着装} * 2' } as never), '未知引用', '数值公式引用文本档按未知引用拒绝');

  // ---- 公式引用作用域（§四）----
  await writeWorldVariable(dataDir, WORLD, 'listWide', { kind: 'cumulative', displayName: '宽名单卡', appliesTo: ['ann', 'bella'] } as never);
  await writeWorldVariable(dataDir, WORLD, 'listNarrow', { kind: 'cumulative', displayName: '窄名单卡', appliesTo: ['ann'] } as never);
  const sc1 = await writeWorldVariable(dataDir, WORLD, 'refInScope', { kind: 'cumulative', displayName: '窄引宽', appliesTo: ['ann'], formula: '{listWide} + 1' } as never);
  ok('refInScope' in sc1.world, '窄名单卡引用覆盖它的宽名单卡（作用域覆盖）通过');
  await throws(
    () => writeWorldVariable(dataDir, WORLD, 'refOutScope', { kind: 'cumulative', displayName: '宽引窄', appliesTo: ['ann', 'bella'], formula: '{listNarrow} + 1' } as never),
    '适用范围',
    '拒绝引用适用范围更窄的名单卡（名单未覆盖）',
  );

  // ---- 世界级重写出厂卡（同 key）----
  const ov1 = await writeWorldVariable(dataDir, WORLD, 'valence', { kind: 'cumulative', displayName: '心情', decay: { mode: 'linear', ratePerSimMin: 0.5 } } as never);
  ok('valence' in ov1.world, '对出厂卡写世界级重写（同 key，自身不算撞名）');
  await throws(() => writeWorldVariable(dataDir, WORLD, 'valence', { kind: 'enum', values: ['a'] } as never), '类型', '拒绝世界级重写改出厂卡类型');
  const ov2 = await deleteWorldVariable(dataDir, WORLD, 'valence');
  ok(!('valence' in ov2.world) && 'sponsorPressure' in ov2.world, '删世界卡：出厂卡重写回落全局、自建卡保留');

  // ---- 世界级补充说明（_extra.json）----
  await writeVariablesExtra(dataDir, WORLD, '  这个世界的角色统一克制。  ');
  const ex = await readVariables(dataDir, WORLD);
  ok(ex.extra.world === '  这个世界的角色统一克制。  ', '世界级补充说明读写往返（原文不裁剪）');

  // ---- 角色变量文件（overrides + cards + extra）----
  const np1 = await writeNpcVariables(dataDir, WORLD, 'aeri', {
    overrides: { currentOutfit: { values: ['常服', '工装围裙', '浴衣'], bands: [{ value: '工装围裙', behavior: '你穿着沾颜料的工装围裙……' } as never] } },
    cards: { inspiration: { displayName: '灵感存量', kind: 'cumulative', range: [0, 100], formula: '{精力} * 0.2' } as never },
    extra: '  她说话带点画室气。  ',
  });
  ok(!!np1.overrides?.currentOutfit && !!np1.cards?.inspiration && np1.extra === '她说话带点画室气。', '写角色变量文件（重写+私有卡+补充说明，补充裁空白）');
  ok(existsSync(path.join(worldDir, 'npcs', 'aeri', 'variables.json')), '角色变量文件落在 npcs/<handle>/variables.json');
  const np2 = await readNpcVariables(dataDir, WORLD, 'aeri');
  ok(np2.cards?.inspiration?.displayName === '灵感存量', '读回角色私有卡');
  await throws(
    () => writeNpcVariables(dataDir, WORLD, 'aeri', { overrides: { currentOutfit: { kind: 'enum' } as never } }),
    '不许带',
    '拒绝角色重写带 kind 字段',
  );
  await throws(
    () => writeNpcVariables(dataDir, WORLD, 'aeri', { cards: { badPriv: { displayName: '坏私有', kind: 'cumulative', formula: '{查无此项} + 1' } as never } }),
    '未知引用',
    '拒绝私有卡公式未知引用',
  );

  // ---- 关系档 ----
  const r0 = await readRelations(dataDir, WORLD, 'aeri');
  ok(Object.keys(r0).length === 0, '无关系目录 → 空表');
  const band = { min: 40, max: 100, name: '老搭档', behavior: '公事公办里带熟稔。' };
  const r1 = await writeRelation(dataDir, WORLD, 'aeri', 'kira_photo', { affinity: [band] });
  ok(r1.kira_photo?.affinity?.[0]?.name === '老搭档', '写对指定某人的关系档并读回');
  ok(existsSync(path.join(worldDir, 'npcs', 'aeri', 'relations', 'kira_photo.json')), '关系档落在 npcs/<handle>/relations/<对方>.json');
  const r2 = await writeRelation(dataDir, WORLD, 'aeri', 'kira_photo', { affinity: [] });
  ok(!('kira_photo' in r2) && !existsSync(path.join(worldDir, 'npcs', 'aeri', 'relations', 'kira_photo.json')), '空关系档 = 删文件');

  // ---- 旁白文件（narrative.yaml）----
  mkdirSync(worldDir, { recursive: true });
  const n0 = await readNarrative(dataDir, WORLD);
  ok(n0.events.length === 0, '无旁白文件 → 空列表');
  const T = Date.parse('2026-07-10 20:00');
  const n1 = await writeNarrative(dataDir, WORLD, [
    { id: 'expo', title: 'CP 展临近', text: '本市最大的同人展月底开幕。', startsAt: T, involves: ['aeri'] },
    { id: 'early', title: '更早的事', text: '上月旧闻。', startsAt: T - 30 * 24 * 3_600_000, endsAt: T - 20 * 24 * 3_600_000 },
  ]);
  ok(n1.events.length === 2 && n1.events[0]?.id === 'early', '写旁白规范化落盘（按时间升序）并读回');
  ok(n1.events[1]?.startsAt === T && n1.events[1]?.involves?.[0] === 'aeri', '时间往返无损（写字符串读回毫秒）、involves 保留');
  await throws(() => writeNarrative(dataDir, WORLD, [{ id: 'x', title: '', text: 'y', startsAt: T }]), '必填', '拒绝缺 title 的旁白事件');
  await throws(() => writeNarrative(dataDir, WORLD, [
    { id: 'dup', title: 'a', text: 'a', startsAt: T },
    { id: 'dup', title: 'b', text: 'b', startsAt: T },
  ]), '重复', '拒绝重复 id');

  // ---- 生活线基线文档（lifeline.yaml 原文，走 NPC 文档白名单）----
  ok(isNpcDoc('lifeline'), 'lifeline 在 NPC 文档白名单');
  const lf = 'guidance: 月底备展\nlines:\n  - id: naginata\n    title: 赶工薙刀\n    status: 打磨中\n';
  await writeNpcDoc(dataDir, WORLD, 'aeri', 'lifeline', lf);
  ok((await readNpcDoc(dataDir, WORLD, 'aeri', 'lifeline')) === lf, 'lifeline.yaml 原文读写往返');

  // ---- 世界级 LLM 策略（llm-policy.json）----
  const p0 = await readLlmPolicy(dataDir, WORLD);
  ok(Object.keys(p0).length === 0, '无策略文件 → 空对象（全跟随全局）');
  const p1 = await writeLlmPolicy(dataDir, WORLD, {
    roles: { rp: 'p|eyes' },
    media: { captionEnabled: false },
    highModel: '',
    junk: '应被剥除',
  });
  ok(p1.roles?.rp === 'p|eyes' && p1.media?.captionEnabled === false, '写策略：roles 与 media（显式 false 保留）落盘');
  ok(!('highModel' in p1) && !('junk' in (p1 as Record<string, unknown>)), '写策略：空档位与未知字段被规范化剥除');
  const p2 = await readLlmPolicy(dataDir, WORLD);
  ok(p2.roles?.rp === 'p|eyes' && p2.media?.captionEnabled === false, '策略读写往返一致');

  // ---- 自动导演配置（gm.json，docs/llm-layer/m5-gm-director.md）----
  const g0 = await readGmFile(dataDir, WORLD);
  ok(g0.enabled === false && g0.standingGuidance === undefined, '无 gm.json → 关、无方针');
  const g1 = await writeGmFile(dataDir, WORLD, { enabled: true, standingGuidance: '  日常向为主。  ' });
  ok(g1.enabled === true && g1.standingGuidance === '日常向为主。', '写 gm.json：开关与方针（裁剪空白）读回');
  const g2 = await writeGmFile(dataDir, WORLD, { standingGuidance: '' });
  ok(g2.enabled === false && g2.standingGuidance === undefined, '缺 enabled 归 false、空方针不落字段');

  // ---- 真人玩家册 / 光环（aura.json，design.md「拟真性防护」）----
  const a0 = await readAuraFile(dataDir, WORLD);
  ok(Object.keys(a0.entries).length === 0, '无 aura.json → 空册');
  const a1 = await writeAuraFile(dataDir, WORLD, { entries: { '@Alice': 'protagonist', bob: 'gentle', junk: 'bogus' as never } });
  ok(a1.entries.alice === 'protagonist' && a1.entries.bob === 'gentle', '写 aura.json：handle 归一化小写、@ 剥除、档位读回');
  ok(!('junk' in a1.entries), '非法档位条目被丢弃');

  // ---- 真人玩家档案（players/<handle>/profile.yaml，m5-player-presence.md §2）----
  const pp0 = await readPlayerFile(dataDir, WORLD, 'realwu');
  ok(Object.keys(pp0).length === 0, '无档 → 空档');
  const pp1 = await writePlayerFile(dataDir, WORLD, '@RealWu', {
    name: '老吴', persona: '  器材摄影师  ',
    facts: [{ text: '圈内小有名气', visibility: 'common' }, { text: '坏层级', visibility: 'bogus' as never }],
  });
  ok(pp1.name === '老吴' && pp1.persona === '器材摄影师' && (pp1.facts ?? []).length === 1, '写档案：name/persona 裁空白、非法层级条目丢弃');
  const handles = await listPlayerHandles(dataDir, WORLD);
  ok(handles.includes('realwu'), '列出有档案的玩家 handle（归一化小写）');
  ok((await readPlayerFile(dataDir, WORLD, 'realwu')).facts?.[0]?.visibility === 'common', '读回层级正确');

  // ---- 氛围号名单（ambient-name-lists.json，docs/m5-ambient-name-lists.md）----
  const nl0 = await readAmbientNameLists(dataDir, WORLD);
  ok(nl0.lists.length === 0 && nl0.useGrammarFallback === false, '无名单文件 → 空表、回落缺省关');
  const nl1 = await writeAmbientNameLists(dataDir, WORLD, {
    lists: [{
      id: 'troupe_a', label: ' 青叶剧团 ', factions: ['北团'],
      sketchTemplate: ' {名字}（{编号}号），青叶剧团驻场演员 ',
      names: [{ d: '安娜', a: 'anna', extra: { 编号: '01' } }, { d: '贝拉', a: 'bella' }],
    }],
  });
  ok(nl1.lists[0]?.label === '青叶剧团' && nl1.lists[0]?.names.length === 2 && nl1.lists[0]?.names[0]?.extra?.['编号'] === '01', '写名单：裁空白、名字行含 extra 往返一致');
  ok(nl1.consumed['troupe_a'] === undefined || nl1.consumed['troupe_a'] === 0, '消耗数来自名册账本（无名册 = 无消耗）');
  await throws(() => writeAmbientNameLists(dataDir, WORLD, { lists: [{ id: 'x', label: 'X', sketchTemplate: 's', names: [] }] }), '名字表为空', '拒绝空名字表');
  await throws(
    () => writeAmbientNameLists(dataDir, WORLD, { lists: [{ id: 'x', label: 'X', sketchTemplate: 's', names: [{ d: 'A', a: 'a1' }, { d: 'B', a: 'A1' }] }] }),
    '名字重复',
    '拒绝名单内英文拼法重复（大小写不敏感）',
  );
  await throws(
    () => writeAmbientNameLists(dataDir, WORLD, {
      lists: [
        { id: 'dup', label: 'X', sketchTemplate: 's', names: [{ d: 'A', a: 'a1' }] },
        { id: 'dup', label: 'Y', sketchTemplate: 's', names: [{ d: 'B', a: 'b1' }] },
      ],
    }),
    'id 重复',
    '拒绝名单 id 重复',
  );

  // ---- 手册链接（顶栏问号 + 世界总览进度清单每项的「看教程」）----
  // 编辑器这边写死了手册的章节文件名。手册那边一改名，这些链接就静默变 404——
  // 没人会去点，等用户点到才发现。所以这里把两边对一遍。
  {
    const tutorialZh = path.resolve(process.cwd(), '..', 'tutorial', 'zh');
    ok(existsSync(path.join(tutorialZh, 'index.html')), '手册首页存在（顶栏问号指向它）');
    for (const [checkKey, page] of Object.entries(TUTORIAL_FOR_CHECK)) {
      ok(existsSync(path.join(tutorialZh, page)), `进度清单「${checkKey}」的教程页存在：zh/${page}`);
    }
  }
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
