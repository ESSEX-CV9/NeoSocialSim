import path from 'node:path';
import { rmSync, existsSync } from 'node:fs';
import { readParams, writeWorldParam, deleteWorldParam } from './param-files.js';
import { readRelations, writeRelation } from './persona-files.js';

/**
 * 编辑器后端文件层冒烟（纯本地）：参数注册表读写 + 服务端三道闸校验 + 关系档读写。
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
  // ---- 参数注册表 ----
  const v0 = await readParams(dataDir, WORLD);
  ok('valence' in v0.global && Object.keys(v0.world).length === 0, '读注册表：全局有内置种子、世界层为空');

  const entry = { displayName: '恰饭压力', range: [0, 100], kind: 'cumulative', baseline: '20', decay: { mode: 'none' }, formula: '8 + (100 - {精力}) * 0.05', llmAdjustable: true };
  const v1 = await writeWorldParam(dataDir, WORLD, 'sponsorPressure', entry);
  ok('sponsorPressure' in v1.world, '写世界级自定义参数（公式引用 {精力} 通过校验）');

  await throws(() => writeWorldParam(dataDir, WORLD, '有 空格', {}), '合法标识符', '拒绝非法 ID');
  await throws(() => writeWorldParam(dataDir, WORLD, 'x2', { displayName: '心情' }), '相撞', '拒绝名字撞内置参数显示名');
  await throws(() => writeWorldParam(dataDir, WORLD, 'valence2', { displayName: '压力2', formula: '{精立} * 2' }), '未知引用', '拒绝公式未知引用（{精立}）');
  await throws(() => writeWorldParam(dataDir, WORLD, 'x3', { displayName: '自我评价' }), '相撞', '拒绝名字撞性格细项');

  const v2 = await writeWorldParam(dataDir, WORLD, 'valence', { displayName: '心情', decay: { mode: 'linear', ratePerSimMin: 0.5 } });
  ok('valence' in v2.world, '允许对内置参数写世界级覆盖（自身键不算撞）');

  const v3 = await deleteWorldParam(dataDir, WORLD, 'valence');
  ok(!('valence' in v3.world) && 'sponsorPressure' in v3.world, '删世界级覆盖（回落全局），自定义参数保留');

  // ---- 关系档 ----
  const r0 = await readRelations(dataDir, WORLD, 'aeri');
  ok(Object.keys(r0).length === 0, '无关系目录 → 空表');
  const band = { min: 40, max: 100, name: '老搭档', behavior: '公事公办里带熟稔。' };
  const r1 = await writeRelation(dataDir, WORLD, 'aeri', 'kira_photo', { affinity: [band] });
  ok(r1.kira_photo?.affinity?.[0]?.name === '老搭档', '写对指定某人的关系档并读回');
  ok(existsSync(path.join(worldDir, 'npcs', 'aeri', 'relations', 'kira_photo.json')), '关系档落在 npcs/<handle>/relations/<对方>.json');
  const r2 = await writeRelation(dataDir, WORLD, 'aeri', 'kira_photo', { affinity: [] });
  ok(!('kira_photo' in r2) && !existsSync(path.join(worldDir, 'npcs', 'aeri', 'relations', 'kira_photo.json')), '空关系档 = 删文件');
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
