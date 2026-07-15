// 一次性迁移：参数系统 v1（params.json + persona-prompt.json + persona-overrides.json）
//   → 变量面板 v2（variables/<key>.json 一卡一文件 + npcs/<handle>/variables.json）。
// 设计 docs/m5-variable-cards.md §五收编、§八落点；契约 shared/src/types/variables.ts。
//
// 产出：
//   全局出厂卡 data/global-config/variables/<key>.json ——
//     情绪五维（params.json 逐条 + persona-prompt.mood 同 key 档搬入 bands，source 省略=runtime）、
//     性格细项（TRAIT_NAMES 每项一卡，source:'profile'/derived，traits 组有档者搬入 bands）、
//     立场双轴（lawfulness/morality，source:'profile'，alignment 组搬入 bands）、
//     关系两面（affinity/salience，source:'relation'，rel 组搬入 bands）、
//     _extra.json（persona-prompt 顶层 extra）。
//   世界卡 data/worlds/<id>/variables/<key>.json —— world params.json 逐条；
//     世界 persona-overrides.json 逐 handle → npcs/<handle>/variables.json（overrides + extra）。
//
// 字段名转换：幅度梯子→amplitudeLadder、状态档→stateAnchors（内层档名保持中文）。
// 幂等：目标文件已存在则跳过（不覆盖——可能已被作者编辑）。
// 缺省只生成新文件、绝不动旧文件；--retire 才把旧文件改名加 .migrated（本轮不用）。
// 用法：node scripts/migrate-params-to-variables.mjs [--dry-run] [--retire] [worldId ...]
//   不带 worldId = data/worlds 下有旧文件的全部世界。
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── 命令行 ──
const rawArgs = process.argv.slice(2);
const DRY = rawArgs.includes('--dry-run');
const RETIRE = rawArgs.includes('--retire');
const worldArgs = rawArgs.filter((a) => !a.startsWith('--'));

// ── shared/src/types/param-refs.ts 名录副本（迁移用；改名请同步该源） ──
const TRAIT_NAMES = [
  { key: 'combativeness', zh: '好斗度' },
  { key: 'partisanship', zh: '站队倾向' },
  { key: 'chaosSeeking', zh: '找事倾向' },
  { key: 'slangDensity', zh: '黑话浓度' },
  { key: 'egoSize', zh: '自我评价' },
  { key: 'insecurity', zh: '玻璃心' },
  { key: 'socialNeed', zh: '社交需求' },
  { key: 'attentionSpan', zh: '耐心' },
];
const ALIGNMENT_NAMES = [
  { key: 'lawfulness', zh: '守序度' },
  { key: 'morality', zh: '善恶度' },
];

// ── 工具 ──
function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, ''));
}

const report = { generated: [], skipped: [], retired: [] };

function writeCard(dir, name, obj) {
  const file = path.join(dir, `${name}.json`);
  const rel = path.relative(root, file);
  if (existsSync(file)) {
    report.skipped.push(rel);
    return;
  }
  report.generated.push(rel);
  if (DRY) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf-8'); // 无 BOM
}

function retire(file) {
  if (!existsSync(file)) return;
  const rel = path.relative(root, file);
  report.retired.push(rel);
  if (DRY) return;
  renameSync(file, `${file}.migrated`);
}

// params.json 一条参数 → 变量面板（字段名转换 + 原样搬运）。
function paramToCard(key, p, extra = {}) {
  const card = { key };
  if (p.displayName != null) card.displayName = p.displayName;
  card.kind = p.kind;
  if (p.range != null) card.range = p.range;
  if (p.values != null) card.values = p.values;
  if (p.freeText != null) card.freeText = p.freeText;
  if (p.baseline != null) card.baseline = p.baseline;
  if (p.decay != null) card.decay = p.decay;
  if (p.formula != null) card.formula = p.formula;
  if (p.llmAdjustable != null) card.llmAdjustable = p.llmAdjustable;
  if (p['幅度梯子'] != null) card.amplitudeLadder = p['幅度梯子'];
  if (p['状态档'] != null) card.stateAnchors = p['状态档'];
  if (p.updateHint != null) card.updateHint = p.updateHint;
  return { ...card, ...extra };
}

// ══ 一、全局出厂卡 ══
function migrateGlobal() {
  const gcDir = path.join(root, 'data', 'global-config');
  const paramsFile = path.join(gcDir, 'params.json');
  const personaFile = path.join(gcDir, 'persona-prompt.json');
  const varDir = path.join(gcDir, 'variables');

  const params = existsSync(paramsFile) ? readJson(paramsFile).params ?? {} : {};
  const persona = existsSync(personaFile) ? readJson(personaFile) : {};
  const mood = persona.mood ?? {};
  const traits = persona.traits ?? {};
  const alignment = persona.alignment ?? {};
  const rel = persona.rel ?? {};

  // 1) 情绪五维（source 省略=runtime；mood 组同 key 档搬入 bands）
  for (const [key, p] of Object.entries(params)) {
    const card = paramToCard(key, p);
    card.bands = mood[key] ?? [];
    writeCard(varDir, key, card);
  }

  // 2) 性格细项（source:'profile'/derived，range [0,100]，traits 组有档者搬入 bands）
  for (const { key, zh } of TRAIT_NAMES) {
    writeCard(varDir, key, {
      key,
      displayName: zh,
      kind: 'derived',
      range: [0, 100],
      llmAdjustable: false,
      source: 'profile',
      bands: traits[key] ?? [],
    });
  }

  // 3) 立场双轴（source:'profile'/derived，range [-100,100]，alignment 组搬入 bands）
  for (const { key, zh } of ALIGNMENT_NAMES) {
    writeCard(varDir, key, {
      key,
      displayName: zh,
      kind: 'derived',
      range: [-100, 100],
      llmAdjustable: false,
      source: 'profile',
      bands: alignment[key] ?? [],
    });
  }

  // 4) 关系两面（source:'relation'/derived；rel 组搬入 bands）
  writeCard(varDir, 'affinity', {
    key: 'affinity',
    displayName: '好感',
    kind: 'derived',
    range: [-100, 100],
    llmAdjustable: false,
    source: 'relation',
    bands: rel.affinity ?? [],
  });
  writeCard(varDir, 'salience', {
    key: 'salience',
    displayName: '熟悉度',
    kind: 'derived',
    range: [0, 1],
    llmAdjustable: false,
    source: 'relation',
    bands: rel.salience ?? [],
  });

  // 5) _extra.json（顶层 extra 原文）
  writeCard(varDir, '_extra', { extra: persona.extra ?? '' });

  if (RETIRE) {
    retire(paramsFile);
    retire(personaFile);
  }
}

// ══ 二、世界卡 ══
function migrateWorld(w) {
  const worldDir = path.join(root, 'data', 'worlds', w);
  const paramsFile = path.join(worldDir, 'params.json');
  const overridesFile = path.join(worldDir, 'persona-overrides.json');
  if (!existsSync(paramsFile) && !existsSync(overridesFile)) return false;

  const before = report.generated.length + report.skipped.length;
  const varDir = path.join(worldDir, 'variables');

  // world params.json → 一卡一文件（appliesTo 缺省全体，不写）
  if (existsSync(paramsFile)) {
    const params = readJson(paramsFile).params ?? {};
    for (const [key, p] of Object.entries(params)) {
      writeCard(varDir, key, paramToCard(key, p));
    }
  }

  // world persona-overrides.json → npcs/<handle>/variables.json（overrides + extra）
  if (existsSync(overridesFile)) {
    const overrides = readJson(overridesFile);
    for (const [handle, ov] of Object.entries(overrides)) {
      const file = { overrides: {} };
      for (const group of ['mood', 'alignment', 'traits', 'rel']) {
        const dims = ov?.[group];
        if (!dims || typeof dims !== 'object') continue;
        for (const [dimKey, bands] of Object.entries(dims)) {
          if (Array.isArray(bands)) file.overrides[dimKey] = { bands };
        }
      }
      if (typeof ov?.extra === 'string' && ov.extra) file.extra = ov.extra;
      if (Object.keys(file.overrides).length === 0) delete file.overrides;
      const dir = path.join(worldDir, 'npcs', handle);
      writeCard(dir, 'variables', file);
    }
  }

  if (RETIRE) {
    retire(paramsFile);
    retire(overridesFile);
  }

  const touched = report.generated.length + report.skipped.length - before;
  console.log(`  · 世界 ${w}: 处理 ${touched} 张卡`);
  return true;
}

// ══ 执行 ══
console.log(DRY ? '=== DRY RUN（不写盘）===' : '=== 迁移 ===');

const gBefore = report.generated.length;
migrateGlobal();
console.log(`全局出厂卡：新增 ${report.generated.length - gBefore} 张`);

const worldsDir = path.join(root, 'data', 'worlds');
let worlds = worldArgs;
if (!worlds.length && existsSync(worldsDir)) {
  worlds = readdirSync(worldsDir).filter((w) => {
    const d = path.join(worldsDir, w);
    return (
      existsSync(path.join(d, 'params.json')) || existsSync(path.join(d, 'persona-overrides.json'))
    );
  });
}
if (!worlds.length) {
  console.log('世界卡：无待迁移世界（data/worlds 下无 params.json / persona-overrides.json）。');
} else {
  console.log('世界卡：');
  for (const w of worlds) {
    if (!migrateWorld(w)) console.log(`  · 世界 ${w}: 无旧文件，跳过`);
  }
}

console.log('\n── 汇总 ──');
console.log(`生成 ${report.generated.length} 个文件，跳过（已存在）${report.skipped.length} 个。`);
if (RETIRE) console.log(`退役旧文件 ${report.retired.length} 个（改名 .migrated）。`);
if (DRY) {
  console.log('\n将生成：');
  for (const f of report.generated) console.log(`  + ${f}`);
  if (report.skipped.length) {
    console.log('将跳过（已存在）：');
    for (const f of report.skipped) console.log(`  = ${f}`);
  }
  if (RETIRE && report.retired.length) {
    console.log('将退役：');
    for (const f of report.retired) console.log(`  ~ ${f}`);
  }
}
