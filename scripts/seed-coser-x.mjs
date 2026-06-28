// 建主角 coser 世界 coser-x（clean slate 垂直切片）：建世界 -> 激活 -> 种入唯一账号
// @aeri_cos（is_bot，命名拟真）-> 对齐 npc-profiles.json 的 userId -> 归档其余世界。
//
// 世界内容文件（npcs/aeri_cos/character.md = RP 资料层、npc-profiles.json = 数值层）已先写在
// data/worlds/coser-x/ 里；建世界只在该文件夹补 world.db + world.json，不清空既有文件。
//
// 前置：后端已起（npm run dev:server）。用法：node scripts/seed-coser-x.mjs
// 可重复跑：世界/账号已存在则跳过创建。归档为非破坏式，可 node scripts/archive-worlds.mjs --restore <id> 恢复。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BASE = process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000';
const AK = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';

const WORLD_ID = 'coser-x';
const WORLD_NAME = 'Coser X';
const HANDLE = 'aeri_cos';
const DISPLAY_NAME = 'Aeri 艾莉';

const profilePath = path.join('data', 'worlds', WORLD_ID, 'npc-profiles.json');

async function api(method, p, body) {
  const headers = { Authorization: `Bearer ${AK}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await res.text();
  let d = null;
  try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: res.ok, status: res.status, body: d, raw: t };
}

async function main() {
  // 0. 后端探活
  const ping = await api('GET', '/api/admin/worlds/active');
  if (ping.status === 0 || ping.status === undefined) throw new Error('后端不可达，请先 npm run dev:server');
  const original = ping.body?.meta?.id ?? null;
  console.log(`后端在跑，原活动世界=${original}`);

  // 1. 建世界（已存在则跳过）。contentRating='all' = 不过滤（最大自由）。
  const create = await api('POST', '/api/admin/worlds', {
    id: WORLD_ID, name: WORLD_NAME, locale: 'zh-CN', contentRating: 'all',
    clock: { scale: 1, paused: false },
  });
  if (create.ok) console.log(`建世界 ${WORLD_ID} 成功`);
  else if (create.status === 409) console.log(`世界 ${WORLD_ID} 已存在，跳过创建`);
  else throw new Error(`建世界失败：${create.status} ${create.raw}`);

  // 2. 激活
  const act = await api('POST', `/api/admin/worlds/${WORLD_ID}/activate`);
  if (!act.ok) throw new Error(`激活失败：${act.status} ${act.raw}`);
  console.log(`已激活 ${WORLD_ID}`);

  // 3. 种入唯一账号（命名拟真、is_bot=1）。已存在则取既有 id。
  let userId;
  const mk = await api('POST', '/api/admin/users', { handle: HANDLE, displayName: DISPLAY_NAME });
  if (mk.ok) {
    userId = mk.body.id;
    console.log(`建号 @${HANDLE} 成功，userId=${userId}`);
  } else if (mk.status === 409) {
    const all = (await api('GET', '/api/admin/users')).body?.users ?? [];
    userId = all.find((u) => u.handle === HANDLE)?.id;
    console.log(`@${HANDLE} 已存在，userId=${userId}`);
  } else {
    throw new Error(`建号失败：${mk.status} ${mk.raw}`);
  }
  if (!userId) throw new Error('拿不到 userId');

  // 4. 对齐 npc-profiles.json 的 userId（文件为准，模拟器直读；userId 须匹配 world.db 账号）
  const raw = fs.readFileSync(profilePath, 'utf8').replace(/^﻿/, '');
  const json = JSON.parse(raw);
  if (json.profiles?.[0] && json.profiles[0].userId !== userId) {
    json.profiles[0].userId = userId;
    fs.writeFileSync(profilePath, JSON.stringify(json, null, 2), 'utf8'); // 无 BOM 给 node 读
    console.log(`已把 npc-profiles.json 的 userId 对齐为 ${userId}`);
  } else {
    console.log(`npc-profiles.json 的 userId 已是 ${userId}，无需改`);
  }

  // 5. 归档其余世界（coser-x 现为活动世界，archive-worlds 无参=归档除活动外全部，非破坏式）
  console.log('\n归档其余世界（非破坏式，可 --restore 恢复）：');
  const arch = spawnSync(process.execPath, ['scripts/archive-worlds.mjs'], { stdio: 'inherit' });
  if (arch.status !== 0) console.log('（归档脚本返回非 0，可手动检查 node scripts/archive-worlds.mjs --list）');

  console.log(`\n完成。活动世界=${WORLD_ID}，唯一账号 @${HANDLE}（pure_llm/silent）。`);
  console.log('下一步 M1：把 LLM 接进 simulator，让该账号真发符合人设的内容。');
}

main().catch((e) => { console.error('seed 失败：', e.message ?? e); process.exit(1); });
