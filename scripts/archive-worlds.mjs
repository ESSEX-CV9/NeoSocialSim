// 世界归档脚本：把世界文件夹在 data/worlds <-> data/worlds-archive 之间移动。
// 归档 = 移出扫描目录，世界从列表消失但完整保留、随时可恢复（非破坏式）。
//
//   node scripts/archive-worlds.mjs                  归档「除当前活动世界外」的全部世界
//   node scripts/archive-worlds.mjs <id> [<id>...]   归档指定世界（拒绝归档活动世界）
//   node scripts/archive-worlds.mjs --restore <id>   把某世界从归档区移回 data/worlds
//   node scripts/archive-worlds.mjs --list           列出活动 / 在库 / 已归档世界
//
// 安全前提：被移动的世界不能是当前活动世界（server 持有其 world.db 句柄）。活动世界
// 记在 data/state.json，本脚本据此拒绝归档活动世界；移动其余世界即使 dev 进程开着也安全。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const worldsDir = path.join(repoRoot, 'data', 'worlds');
const archiveDir = path.join(repoRoot, 'data', 'worlds-archive');
const stateFile = path.join(repoRoot, 'data', 'state.json');

/** 读 server 活动世界 id（容忍缺文件 / BOM）。 */
function activeWorldId() {
  if (!fs.existsSync(stateFile)) return null;
  try {
    const raw = fs.readFileSync(stateFile, 'utf8').replace(/^﻿/, '');
    return JSON.parse(raw).activeWorldId ?? null;
  } catch {
    return null;
  }
}

/** 列出某目录下「含 world.json」的世界 id。 */
function listWorlds(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'world.json')))
    .map((e) => e.name)
    .sort();
}

/** 同卷优先用 rename（原子、快）；跨卷退回 cp + rm。 */
function moveDir(src, dst) {
  if (fs.existsSync(dst)) throw new Error(`目标已存在，拒绝覆盖：${dst}`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function printList() {
  const active = activeWorldId();
  console.log(`活动世界: ${active ?? '(无)'}`);
  console.log(`在库世界 (data/worlds): ${listWorlds(worldsDir).join(', ') || '(空)'}`);
  console.log(`已归档   (data/worlds-archive): ${listWorlds(archiveDir).join(', ') || '(空)'}`);
}

function archive(ids) {
  const active = activeWorldId();
  const present = listWorlds(worldsDir);
  const targets = ids.length ? ids : present.filter((id) => id !== active);

  if (!targets.length) {
    console.log('没有需要归档的世界。');
    return;
  }

  for (const id of targets) {
    if (id === active) {
      console.log(`⏭  跳过 ${id}：它是当前活动世界，不能归档（请先在网页/编辑器切到别的世界）。`);
      continue;
    }
    if (!present.includes(id)) {
      console.log(`⏭  跳过 ${id}：data/worlds 下不存在该世界。`);
      continue;
    }
    moveDir(path.join(worldsDir, id), path.join(archiveDir, id));
    console.log(`📦 已归档 ${id} → data/worlds-archive/${id}`);
  }
  console.log('');
  printList();
}

function restore(id) {
  if (!id) throw new Error('--restore 需要一个世界 id');
  const src = path.join(archiveDir, id);
  if (!fs.existsSync(path.join(src, 'world.json'))) throw new Error(`归档区不存在世界：${id}`);
  moveDir(src, path.join(worldsDir, id));
  console.log(`♻  已恢复 ${id} → data/worlds/${id}`);
  console.log('');
  printList();
}

const args = process.argv.slice(2);
if (args[0] === '--list') {
  printList();
} else if (args[0] === '--restore') {
  restore(args[1]);
} else {
  archive(args.filter((a) => !a.startsWith('--')));
}
