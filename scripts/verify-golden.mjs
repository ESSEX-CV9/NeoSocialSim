// L5-5 金标准端到端契约验收（自动断言，自带 fixture 现写现清）。
// 依据 docs/m5-real-usage-contract.md 金标准七步 + docs/llm-layer/m5-content-production.md L5 经济的可观测承诺。
// 现建两个全新 ASCII 世界（不依赖任何预置世界 / 不花 LLM）：纯模拟号 + 预置库存 fixture + 高热活跃话题，
// 驱动一段真实时间后断言——契约七步 + 帖/回复形态忠实 + 库存消费(source) + 注意力分档 + 推送级联 + 打包错峰不同作者。
// 跑完恢复原活动世界并删除测试世界。失败退码 1。
//
// 前置：后端已启动（npm run dev:server）。**运行期间不要另开 npm run dev:simulator**（本脚本自起一个模拟器，
// 两个模拟器同时驱动会互相干扰——L5-5 会话曾踩此坑）。
// 用法：node scripts/verify-golden.mjs
//
// 注：模板占比 / 媒体配图 / alignment 语气可辨 属 live 观察项（需真 LLM），本脚本不验，见 devlog + 既有 smoke:media。

import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const BASE = process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000';
const AK = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';
const TS = Date.now().toString(36);
const W1 = `gold${TS}a`;
const W2 = `gold${TS}b`;
const TOPIC = 'benchmark-leak';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function api(method, p, body) {
  const headers = { Authorization: `Bearer ${AK}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await res.text();
  let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: res.ok, status: res.status, body: d, raw: t };
}
async function apiOrThrow(method, p, body) {
  const r = await api(method, p, body);
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${String(r.raw).slice(0, 160)}`);
  return r.body;
}

function worldDb(worldId) { return new Database(path.join('data', 'worlds', worldId, 'world.db'), { readonly: true, fileMustExist: true }); }
function npcDb(worldId) { return new Database(path.join('data', 'worlds', worldId, 'npc-state.db'), { readonly: true, fileMustExist: true }); }
function countPosts(worldId) {
  try { const db = worldDb(worldId); const n = db.prepare('SELECT COUNT(*) c FROM posts').get().c; db.close(); return n; } catch { return -1; }
}

async function getStatus() { const r = await api('GET', '/api/simulator/status'); return r.ok ? r.body : null; }
async function waitForStatus(pred, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { const s = await getStatus(); if (s && pred(s)) return s; await sleep(1500); }
  console.log(`  (等待超时：${label})`);
  return await getStatus();
}
async function waitUntil(fn, timeoutMs, stepMs = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { if (await fn()) return true; await sleep(stepMs); }
  return false;
}

async function setupWorld(id, accounts) {
  await apiOrThrow('POST', '/api/admin/worlds', { id, name: id, locale: 'en', contentRating: 'all', clock: { scale: 60, paused: false } });
  await apiOrThrow('POST', `/api/admin/worlds/${id}/activate`);
  const created = [];
  for (const a of accounts) {
    const r = await api('POST', '/api/admin/users', { handle: a.handle, displayName: a.displayName });
    if (!r.ok) throw new Error(`建号 @${a.handle} 失败：${r.status} ${r.raw}`);
    created.push({ ...a, userId: r.body.id });
    await apiOrThrow('PUT', `/api/admin/npc-profiles/${r.body.id}`, {
      drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: a.alignment, factions: ['tech'], interests: ['tech', 'benchmark'],
      chronotype: 'balanced', postingArchetype: 'active',
      activeHoursStart: 0, activeHoursEnd: 24,
      postProbability: 1, likeProbability: 0.5, repostProbability: 0.1, replyProbability: 0.5,
      actionIntervalMinutes: 1,
      poolAffinities: { '通用水贴-短': 1 },
    });
  }
  // 高热活跃话题（tags = 受众词，与账号 factions/interests 相交 → 可领取 + 立场门放行 + 热度抬档）。
  const topics = (await api('GET', '/api/admin/topics')).body?.topics ?? [];
  let t = topics.find((x) => x.title === TOPIC);
  if (!t) { const r = await apiOrThrow('POST', '/api/admin/topics', { title: TOPIC, description: 'review sample tuning scandal', heat: 0.85, tags: ['tech'] }); t = r.topic ?? r; }
  await apiOrThrow('PATCH', `/api/admin/topics/${t.id}`, { heat: 0.85, stage: 'peak', tags: ['tech'] });
  return created;
}

/** 预置库存 fixture（tsx 播种器，无 LLM；v2 有主——owners=世界的 pure_sim 账号）。用世界当前模拟时间当 simNow。 */
function seedInventory(worldId, owners) {
  const ownerSpec = owners.map((o) => `${o.userId}:${o.handle}`).join(',');
  return new Promise((resolve, reject) => {
    api('GET', '/api/admin/worlds/active').then((r) => {
      const simNow = r.body?.meta?.clock?.simTimeMs ?? Date.now();
      const child = spawn(process.execPath, ['--import', 'tsx', 'simulator/src/tools/seed-inventory-fixture.ts', worldId, String(simNow), ownerSpec], { cwd: process.cwd() });
      let out = '';
      child.stdout.on('data', (d) => { out += d; process.stdout.write(`  [seed] ${d}`); });
      child.stderr.on('data', (d) => process.stdout.write(`  [seed] ${d}`));
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`seeder exit ${code}`))));
    });
  });
}

const ACCOUNTS_1 = [
  { handle: 'techbench_ray', displayName: 'Ray', alignment: { lawfulness: 40, morality: 0 } },
  { handle: 'siliconjoe', displayName: 'Joe', alignment: { lawfulness: -20, morality: 20 } },
  { handle: 'framechaser', displayName: 'Kim', alignment: { lawfulness: 10, morality: 30 } },
  { handle: 'thermalpaste', displayName: 'Dan', alignment: { lawfulness: -30, morality: -10 } },
];
const ACCOUNTS_2 = [
  { handle: 'wattson_lab', displayName: 'Watts', alignment: { lawfulness: 30, morality: 10 } },
  { handle: 'benchrunner', displayName: 'Lee', alignment: { lawfulness: -10, morality: 20 } },
];

async function main() {
  console.log(`金标准契约验收：W1=${W1} W2=${W2}\n`);
  const original = (await api('GET', '/api/admin/worlds/active')).body?.meta?.id ?? null;
  console.log(`原活动世界=${original}（跑完恢复）\n`);
  let sim = null;
  try {
    // 1. 建 W1 + 账号（is_bot / 命名拟真）
    console.log('[1] 建 W1 + 纯模拟号 + 高热活跃话题');
    const created1 = await setupWorld(W1, ACCOUNTS_1);
    const users1 = (await apiOrThrow('GET', '/api/admin/users')).users;
    const driven = users1.filter((u) => ACCOUNTS_1.some((a) => a.handle === u.handle));
    check('代理建号 is_bot=1', driven.length === ACCOUNTS_1.length && driven.every((u) => u.isBot === 1), `found=${driven.length}`);

    // 2. 命名拒绝（暴露虚拟身份的命名）
    for (const h of ['sim_x', 'newsbot', 'npc_a', 'user01']) {
      const r = await api('POST', '/api/admin/users', { handle: h, displayName: 'X' });
      check(`拒绝 bot 命名 @${h}`, !r.ok, `status=${r.status}`);
    }

    // 3. 预置库存 fixture（无 LLM）
    console.log('[3] 预置库存 fixture（v2 有主）');
    await seedInventory(W1, created1);
    { const db = npcDb(W1);
      const n = db.prepare('SELECT COUNT(*) c FROM inventory_item WHERE retired=0').get().c;
      const owned = db.prepare('SELECT COUNT(*) c FROM inventory_item WHERE retired=0 AND owner_user_id IS NOT NULL').get().c;
      db.close();
      check('库存 fixture 已入库且全部有主', n >= 20 && owned === n, `inventory=${n} owned=${owned}`); }

    // 4. 启动模拟器（跟随活动世界）
    console.log('[4] 启动模拟器');
    sim = spawn(process.execPath, ['--import', 'tsx', 'simulator/src/index.ts'], { cwd: process.cwd() });
    sim.stdout.on('data', (d) => process.stdout.write(`  [sim] ${d}`.slice(0, 200)));
    sim.stderr.on('data', (d) => process.stdout.write(`  [sim] ${d}`.slice(0, 200)));
    const s4 = await waitForStatus((s) => s.running && s.boundWorldId === W1 && s.accountCount === ACCOUNTS_1.length, 40000, '模拟器绑定 W1');
    check('模拟器绑定 W1 并登录账号', s4?.boundWorldId === W1 && s4?.accountCount === ACCOUNTS_1.length, `bound=${s4?.boundWorldId} accts=${s4?.accountCount}`);

    // 5. 运转：顶层帖 + 回复出现
    console.log('[5] 运转，等内容（顶层帖 + 回复 + 打包串）');
    await waitUntil(() => {
      try { const db = worldDb(W1); const top = db.prepare('SELECT COUNT(*) c FROM posts WHERE reply_to_id IS NULL').get().c;
        const rep = db.prepare('SELECT COUNT(*) c FROM posts WHERE reply_to_id IS NOT NULL').get().c; db.close(); return top >= 3 && rep >= 2; } catch { return false; }
    }, 90000);

    const db = worldDb(W1);
    const users = Object.fromEntries(db.prepare('SELECT id,handle FROM users').all().map((u) => [u.id, u.handle]));
    const posts = db.prepare('SELECT id,author_id,reply_to_id FROM posts').all();
    const top = posts.filter((p) => !p.reply_to_id), rep = posts.filter((p) => p.reply_to_id);
    check('时间线有顶层帖', top.length > 0, `top=${top.length}`);
    check('时间线有回复', rep.length > 0, `rep=${rep.length}`);
    const topIds = new Set(top.map((p) => p.id));
    const allIds = new Set(posts.map((p) => p.id));
    check('回复挂在真实父帖下（形态忠实）', rep.length > 0 && rep.every((p) => allIds.has(p.reply_to_id)), `parents ok`);
    db.close();

    // 6. L5 观测：source / 注意力档 / 级联 / 打包错峰不同作者
    const ns = npcDb(W1);
    const src = Object.fromEntries(ns.prepare('SELECT source,COUNT(*) n FROM sim_post_meta GROUP BY source').all().map((r) => [r.source, r.n]));
    check('库存被消费（source=inventory）', (src.inventory ?? 0) > 0, `source=${JSON.stringify(src)}`);
    const tiers = Object.fromEntries(ns.prepare("SELECT attention_tier,COUNT(*) n FROM sim_post_meta WHERE attention_tier IS NOT NULL GROUP BY attention_tier").all().map((r) => [r.attention_tier, r.n]));
    check('注意力分档（热帖非低档）', (tiers.mid ?? 0) + (tiers.high ?? 0) > 0, `tiers=${JSON.stringify(tiers)}`);
    const casc = ns.prepare('SELECT COUNT(*) c FROM cascade_reaction').get().c;
    check('推送级联入队（延迟反应）', casc > 0, `cascade rows=${casc}`);
    // 打包发布：inventory_publish 有进度，且发布出的串多楼由 ≥2 不同作者、错峰（created_at 不全同）
    const pubDone = ns.prepare("SELECT COUNT(*) c FROM inventory_publish WHERE state IN ('active','done')").get().c;
    check('打包发布器启动（inventory_publish）', pubDone > 0, `plans=${pubDone}`);
    ns.close();
    // 打包串错峰+不同作者：找一个有 ≥3 回复的根帖，看作者数与时间分布
    const db2 = worldDb(W1);
    const usersM = Object.fromEntries(db2.prepare('SELECT id,handle FROM users').all().map((u) => [u.id, u.handle]));
    const roots = db2.prepare('SELECT reply_to_id root, COUNT(*) c FROM posts WHERE reply_to_id IS NOT NULL GROUP BY reply_to_id ORDER BY c DESC LIMIT 1').all();
    if (roots[0]) {
      const kids = db2.prepare('SELECT author_id, created_at FROM posts WHERE reply_to_id=?').all(roots[0].root);
      const authors = new Set(kids.map((k) => k.author_id));
      const times = new Set(kids.map((k) => k.created_at));
      check('热帖串多作者（不自言自语/不一人刷屏）', authors.size >= 2, `root#${roots[0].root} 回复${kids.length} 作者${authors.size}`);
      check('热帖串错峰（不同时刻发出）', times.size >= 2, `distinct times=${times.size}`);
    } else {
      check('热帖串多作者（不自言自语/不一人刷屏）', false, '无回复串');
      check('热帖串错峰（不同时刻发出）', false, '无回复串');
    }
    db2.close();

    // 7. 切 W2：flush W1、写 W2、不写 W1
    console.log('[7] 建 W2 并切换（跟随活动世界 / flush / 不写旧世界）');
    const created2 = await setupWorld(W2, ACCOUNTS_2);
    await seedInventory(W2, created2); // W2 也预置库存：走打包/库存快速路径，避免只靠慢速 FSM 顶层帖
    await apiOrThrow('POST', `/api/admin/worlds/${W2}/activate`);
    const s7 = await waitForStatus((s) => s.boundWorldId === W2 && s.accountCount === ACCOUNTS_2.length, 30000, '模拟器绑定 W2');
    check('切到 W2 后 flush 了 W1', s7?.lastFlushedWorldId === W1, `lastFlushed=${s7?.lastFlushedWorldId}`);
    check('模拟器重登 W2', s7?.boundWorldId === W2 && s7?.accountCount === ACCOUNTS_2.length, `bound=${s7?.boundWorldId}`);
    await sleep(2000);
    const w1Before = countPosts(W1);
    const grew2 = await waitUntil(() => countPosts(W2) > 0, 75000);
    check('W2 用其配置发帖', grew2, `W2 posts=${countPosts(W2)}`);
    check('W2 期间不写 W1（无串写）', countPosts(W1) === w1Before, `W1 ${w1Before}->${countPosts(W1)}`);

    // 8. 切回 W1：恢复驱动
    console.log('[8] 切回 W1');
    await apiOrThrow('POST', `/api/admin/worlds/${W1}/activate`);
    const s8 = await waitForStatus((s) => s.boundWorldId === W1 && s.accountCount === ACCOUNTS_1.length, 30000, '模拟器绑回 W1');
    check('切回后模拟器重绑 W1', s8?.boundWorldId === W1, `bound=${s8?.boundWorldId}`);
  } finally {
    console.log('\n[cleanup] 停模拟器、恢复原活动世界、删测试世界');
    if (sim) { sim.kill(); await sleep(1500); }
    if (original) { try { await api('POST', `/api/admin/worlds/${original}/activate`); } catch { /* ignore */ } }
    for (const id of [W1, W2]) { const r = await api('DELETE', `/api/admin/worlds/${id}`); console.log(`  删 ${id}: ${r.ok ? 'ok' : `失败 ${r.status}`}`); }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) { console.log('失败项：' + failed.map((f) => f.name).join('；')); process.exit(1); }
  console.log('金标准契约验收全部通过。');
  process.exit(0);
}

main().catch((e) => { console.error('验收脚本异常：', e); process.exit(1); });
