// 建 L5-5 金标准观察世界 tide「潮汐」（现代中文互联网综合平台，多题材群像）：
//   建世界 -> 激活 -> 代理建 12 个具名号（is_bot、命名拟真）-> 对齐 npc-profiles.json 的 userId
//   -> 种入 2 个活跃话题（供注意力配给演高档热帖串）。
//
// 世界内容文件（npc-profiles.json / npcs/<handle>/* / evergreen-topics.json / ambient-roster.json）
// 已先写在 data/worlds/tide/ 里；本脚本只补 world.db + world.json 与账号，不清空既有文件。
//
// 前置：后端已起（npm run dev:server）。用法：node scripts/seed-golden-world.mjs
// 可重复跑：世界/账号/话题已存在则复用，不重复建。非破坏式（不归档其它世界）。

import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000';
const AK = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';

const WORLD_ID = 'tide';
const WORLD_NAME = '潮汐';
const profilePath = path.join('data', 'worlds', WORLD_ID, 'npc-profiles.json');

// handle -> 拟真显示名（displayName 不入 npc-profiles.json，故在此定义）。
const DISPLAY = {
  benchlab_mai: '老麦·硬核实验室',
  manman_cos: '满满Mann',
  kun_adc: '阿坤Kkun',
  chen_imaging: '老陈·陈氏影像',
  sugar_fan: '糖水饭',
  esports_daily: '电竞快报',
  zhou_talks: '老周说事',
  digi_jun: '数码君日报',
  citypulse_news: '城市快讯',
  ewaste_lao: '捡垃圾的老李',
  zhainichang: '阿宅日常',
  rank_diff: '上分狂魔',
};

// 活跃话题（tags = 受众词，须与账号 factions/interests 相交才被领取；高 heat + peak 阶段=高档舞台）。
const ACTIVE_TOPICS = [
  {
    title: '厂商送测机特调风波',
    description: '有测评博主实测发现某厂"送测机"性能功耗好得反常、疑似特调，零售机达不到；视频疑被下架，引发"测评生态"大讨论。数码圈站队。',
    heat: 0.85,
    tags: ['数码'],
    stage: 'peak',
  },
  {
    title: '顶流约拍尾款撕逼',
    description: '一位摄影师公开挂某 coser 约拍拖尾款、模糊署名，晒"零修原图"打脸；圈内就约拍合同/版权/署名站队互撕。',
    heat: 0.8,
    tags: ['coser', '摄影'],
    stage: 'peak',
  },
];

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
  console.log(`后端在跑，原活动世界=${ping.body?.meta?.id ?? '(无)'}`);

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

  // 3. 读 npc-profiles.json，按 handle 代理建号（is_bot=1），拿 userId。
  const raw = fs.readFileSync(profilePath, 'utf8').replace(/^﻿/, '');
  const json = JSON.parse(raw);
  const existing = (await api('GET', '/api/admin/users')).body?.users ?? [];
  const idByHandle = new Map(existing.map((u) => [u.handle, u.id]));

  for (const p of json.profiles) {
    const handle = p.handle;
    const displayName = DISPLAY[handle] ?? handle;
    if (idByHandle.has(handle)) {
      console.log(`  @${handle} 已存在，userId=${idByHandle.get(handle)}`);
      continue;
    }
    const mk = await api('POST', '/api/admin/users', { handle, displayName });
    if (mk.ok) {
      idByHandle.set(handle, mk.body.id);
      console.log(`  建号 @${handle}（${displayName}）userId=${mk.body.id}`);
    } else {
      throw new Error(`建号 @${handle} 失败：${mk.status} ${mk.raw}`);
    }
  }

  // 4. 对齐 npc-profiles.json 的 userId（文件为准，模拟器直读；userId 须匹配 world.db 账号）。
  let changed = false;
  for (const p of json.profiles) {
    const id = idByHandle.get(p.handle);
    if (id && p.userId !== id) { p.userId = id; changed = true; }
  }
  if (changed) {
    fs.writeFileSync(profilePath, JSON.stringify(json, null, 2), 'utf8'); // 无 BOM 给 node 读
    console.log('已把 npc-profiles.json 的 userId 对齐到真实账号 id');
  } else {
    console.log('npc-profiles.json 的 userId 已对齐，无需改');
  }

  // 5. 种活跃话题（已存在同名则复用；建后 patch heat/stage 到高档）。
  const topics = (await api('GET', '/api/admin/topics')).body?.topics ?? [];
  const topicByTitle = new Map(topics.map((t) => [t.title, t]));
  for (const t of ACTIVE_TOPICS) {
    let existing = topicByTitle.get(t.title);
    if (!existing) {
      const r = await api('POST', '/api/admin/topics', { title: t.title, description: t.description, heat: t.heat, tags: t.tags });
      if (!r.ok) throw new Error(`建话题「${t.title}」失败：${r.status} ${r.raw}`);
      existing = r.body.topic ?? r.body;
      console.log(`  建活跃话题「${t.title}」id=${existing.id}`);
    } else {
      console.log(`  话题「${t.title}」已存在 id=${existing.id}`);
    }
    // patch 到目标 heat/stage（建号缺省 stage=emerging/heat=0.5，需抬到高档）。
    const up = await api('PATCH', `/api/admin/topics/${existing.id}`, { heat: t.heat, stage: t.stage, tags: t.tags });
    if (!up.ok) throw new Error(`改话题「${t.title}」失败：${up.status} ${up.raw}`);
  }

  console.log(`\n完成。活动世界=${WORLD_ID}「${WORLD_NAME}」，${json.profiles.length} 个具名号 + 2 活跃话题。`);
  console.log('下一步：起模拟器（npm run dev:simulator），温和倍率观察；或跑 node scripts/verify-golden.mjs 自动契约验收。');
}

main().catch((e) => { console.error('seed 失败：', e.message ?? e); process.exit(1); });
