/** 隔离验证：快照/复原是否正确纳入并还原 npc-state.db（临时目录，无 server/无端口）。用后删除。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WorldManager } from '../core/world/world-manager.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('  ok - ' + msg);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snaptest-'));
const worldsDir = path.join(root, 'worlds');
const stateFile = path.join(root, 'state.json');
fs.mkdirSync(worldsDir, { recursive: true });

try {
  const wm = new WorldManager(worldsDir, stateFile);
  wm.create({ id: 'snaptest', name: 'Snap Test' });
  wm.activate('snaptest');

  const worldDir = path.join(worldsDir, 'snaptest');
  const npc = path.join(worldDir, 'npc-state.db');

  // 1) 快照应带上 npc-state.db
  fs.writeFileSync(npc, 'BRAIN_V1');
  await wm.createSnapshot('base', 'baseline');
  const snapNpc = path.join(worldDir, 'snapshots', 'base', 'npc-state.db');
  assert(fs.existsSync(snapNpc), '快照目录含 npc-state.db');
  assert(fs.readFileSync(snapNpc, 'utf8') === 'BRAIN_V1', '快照内 npc-state.db 内容正确');

  // 2) 复原应把 npc-state.db 一并回滚
  fs.writeFileSync(npc, 'BRAIN_V2_FUTURE');
  wm.restoreSnapshot('base');
  assert(fs.readFileSync(npc, 'utf8') === 'BRAIN_V1', '复原后 npc-state.db 回到 BRAIN_V1');

  // 3) 快照不含 npc-state.db（老快照）时，复原应清掉活库让模拟器重建
  fs.rmSync(npc, { force: true });
  await wm.createSnapshot('base2');
  fs.writeFileSync(npc, 'STRAY');
  wm.restoreSnapshot('base2');
  assert(!fs.existsSync(npc), '复原缺 npc-state.db 的快照时清掉活库');

  wm.shutdown();
  console.log('PASS: 快照/复原 npc-state.db 一致性验证通过');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
