import path from 'node:path';
import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { NpcStateStore } from './npc-state-store.js';
import { maintain } from '../systems/sm/maintain.js';

/**
 * Phase 1 模块冒烟：验证 NPC 内态组件 + npc-state.db 持久化 + maintain 衰减 + 启动 Gap Mitigation，
 * 不依赖社交站 HTTP（纯本地：TuningService 读全局 defaults + EntityRegistry 派生 + NpcStateStore 读写）。
 * 跑：npm run smoke:state -w @socialsim/simulator
 */

let passed = 0;
let failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
function close(a: number, b: number, tol = 0.5): boolean {
  return Math.abs(a - b) <= tol;
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'phase1-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });

const profA: NpcProfile = {
  userId: 9001, handle: 'lin_chen', drivingMode: 'pure_sim', degradePolicy: 'degrade',
  alignment: { lawfulness: -60, morality: -30 }, interests: ['手游'], factions: ['二游'],
  chronotype: 'balanced', postingArchetype: 'kol',
};
const profB: NpcProfile = {
  userId: 9002, handle: 'you_you', drivingMode: 'pure_sim', degradePolicy: 'degrade',
  alignment: { lawfulness: 60, morality: 50 }, interests: ['摄影'], factions: ['摄影'],
  chronotype: 'early', postingArchetype: 'lurker',
};
const accA = { userId: '9001', displayName: '林辰', profile: profA };
const accB = { userId: '9002', displayName: '悠悠', profile: profB };

const tuning = new TuningService(dataDir);
tuning.load(WORLD); // 全局 defaults + 无世界 override

const SIM0 = 1_700_000_000_000;

try {
  // 1) 派生：mood baseline 因人而异（confidence = egoSize；好战不同→volatility 不同）。
  const reg = new EntityRegistry();
  const a = reg.register(accA, tuning);
  const b = reg.register(accB, tuning);
  ok(a.mood.confidence === a.profile.persona.egoSize, `A confidence baseline = egoSize (${a.mood.confidence})`);
  ok(a.mood.volatility !== b.mood.volatility, `A/B volatility baseline 不同 (${a.mood.volatility} vs ${b.mood.volatility})`);
  ok(a.profile.archetype === 'kol' && b.profile.archetype === 'lurker', 'archetype 从档案带入');

  // 2) 开库 + 新 NPC 装载（无行→保留默认、enteredAt 校准）。
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  store.loadInto([a, b], SIM0, 1);
  ok(a.activity.enteredAt === SIM0, 'fresh NPC activity.enteredAt 校到当前 sim 时间');

  // 3) maintain 衰减：valence 拉高后向 baseline(0) 回归。
  a.mood.valence = 90;
  maintain(a, 10, 10 / 60, SIM0 + 600_000, tuning);
  ok(a.mood.valence < 90 && a.mood.valence > 0, `maintain 后 valence 向 baseline 回归 (${a.mood.valence.toFixed(2)})`);
  const valenceAfterMaintain = a.mood.valence;

  // 4) 强制 flush → 关库。
  store.flush([a, b], SIM0 + 600_000, true);
  store.close();

  // 5) 直查库：2 行、user_version=10（…v8=+meta.attention_tier/injected_replies +cascade_reaction；v9=+inventory 归属列；v10=+scheduled_published）。
  const db = new Database(path.join(worldDir, 'npc-state.db'));
  const rowCount = (db.prepare('SELECT COUNT(*) AS c FROM npc_state').get() as { c: number }).c;
  const uv = db.pragma('user_version', { simple: true }) as number;
  ok(rowCount === 2, `npc-state.db 有 2 行 (${rowCount})`);
  ok(uv === 10, `user_version = 10 (${uv})`);
  db.close();

  // 6) 重启往返（gap≈0）：新建实体 + 装载 → valence 还原到落盘值。
  const store2 = new NpcStateStore(dataDir, tuning);
  store2.setWorld(WORLD);
  const reg2 = new EntityRegistry();
  const a2 = reg2.register(accA, tuning);
  const b2 = reg2.register(accB, tuning);
  store2.loadInto([a2, b2], SIM0 + 600_000, 1);
  ok(close(a2.mood.valence, valenceAfterMaintain), `重启往返 valence 还原 (${a2.mood.valence.toFixed(2)} ≈ ${valenceAfterMaintain.toFixed(2)})`);
  store2.close();
  const valenceRoundTrip = a2.mood.valence;

  // 7) Gap Mitigation：把 saved_at_real_ms 回拨 1 小时，重启装载 → 多折算 1h 衰减，valence 更接近 baseline。
  const db2 = new Database(path.join(worldDir, 'npc-state.db'));
  db2.prepare('UPDATE npc_state SET saved_at_real_ms = saved_at_real_ms - 3600000').run();
  db2.close();
  const store3 = new NpcStateStore(dataDir, tuning);
  store3.setWorld(WORLD);
  const reg3 = new EntityRegistry();
  const a3 = reg3.register(accA, tuning);
  store3.loadInto([a3], SIM0 + 600_000, 1);
  ok(a3.mood.valence < valenceRoundTrip, `gap 1h 后 valence 进一步回归 (${a3.mood.valence.toFixed(2)} < ${valenceRoundTrip.toFixed(2)})`);
  store3.close();
} finally {
  rmSync(worldDir, { recursive: true, force: true });
}

console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
