// 给 tide「潮汐」的 12 个具名号补身份：头像 + 横幅 + 简介 + 认证。
// 每号 login-as 拿用户 token → 搜图入库（以该号身份，满足 avatar/banner 须本人拥有的校验）
// → PATCH /api/users/me 设 avatarMediaId/bannerMediaId/bio/verified。
// 搜图失败（外部源不稳）不阻塞——仍设 bio/认证，图留空下次补。
//
// 前置：后端已起、tide 为活动世界（已建号）。用法：node scripts/set-golden-identity.mjs

const BASE = process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000';
const AK = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';

// 认证：personal=个人认证（KOL/创作者）、org=机构认证（资讯/新闻号）、none=路人。
const IDENTITY = [
  { handle: 'benchlab_mai', verified: 'personal', bio: '硬核数码测评 / 拿数据说话，恰饭必标注留缺点 / 团队：硬核实验室', avatar: 'smartphone processor chip macro', banner: 'computer hardware test bench lab' },
  { handle: 'manman_cos', verified: 'personal', bio: '二次元 coser / 原神·崩铁·绝区零 / 出片砸钱不砸人 / 摄影 @sugar_fan / 商务私', avatar: 'cosplay portrait anime girl', banner: 'anime convention cosplay stage' },
  { handle: 'kun_adc', verified: 'personal', bio: 'TG战队 ADC / 直播晚上八点 / 冲就完事了 / 商务勿扰', avatar: 'esports pro player gaming', banner: 'esports arena tournament stage' },
  { handle: 'chen_imaging', verified: 'personal', bio: '陈氏影像 / 影视器材 · 影像技术 / 无限进步 / 商单私信', avatar: 'cinema camera filmmaker', banner: 'film production set camera crew' },
  { handle: 'sugar_fan', verified: 'personal', bio: '上海人像摄影 / 糖水日记 up / 约拍私 / 已婚已育中年男，穷', avatar: 'photographer camera portrait', banner: 'portrait photography sunset backlight' },
  { handle: 'esports_daily', verified: 'org', bio: '电竞赛事资讯 / LOL·CS2·DOTA2 战报·转会·赛程 / 24h 更新', avatar: 'esports gaming logo controller', banner: 'esports tournament stage crowd' },
  { handle: 'zhou_talks', verified: 'personal', bio: '社会·民生·财经观察 / 我说句实话 / 合作私信，观点仅代表个人', avatar: 'man portrait glasses serious', banner: 'city skyline dusk' },
  { handle: 'digi_jun', verified: 'org', bio: '数码资讯 · 新品开箱 · 每日更新', avatar: 'smartphone gadgets flatlay', banner: 'technology gadgets desk setup' },
  { handle: 'citypulse_news', verified: 'org', bio: '本地快讯 / 突发·民生·辟谣 / 第一时间', avatar: 'news microphone press', banner: 'city skyline news' },
  { handle: 'ewaste_lao', verified: 'none', bio: '捡垃圾装机爱好者 / 二手洋垃圾 / 性价比就是快乐', avatar: 'old computer motherboard parts', banner: 'diy pc build workbench' },
  { handle: 'zhainichang', verified: 'none', bio: '二次元宅 / 追番·抽卡·催片 / 一天不看番浑身难受', avatar: 'anime figure collection desk', banner: 'anime figures shelf display' },
  { handle: 'rank_diff', verified: 'none', bio: '王者路上 / 看比赛比打游戏还上头 / 演员退散', avatar: 'gaming keyboard rgb closeup', banner: 'gaming room setup neon' },
];

async function api(method, p, token, body) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await res.text();
  let d = null;
  try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { ok: res.ok, status: res.status, body: d, raw: t };
}

/** 搜一张图，入库为该 token 用户拥有，返回 mediaId 或 null（失败不抛）。 */
async function grabImage(token, query) {
  try {
    const s = await api('GET', `/api/media-search?q=${encodeURIComponent(query)}&rating=safe`, token);
    if (!s.ok) return null;
    const results = Array.isArray(s.body) ? s.body : (s.body?.results ?? s.body?.items ?? []);
    for (const r of results.slice(0, 4)) {
      const url = r?.url ?? r?.imageUrl ?? r?.fullUrl ?? r?.originalUrl;
      const source = r?.source;
      if (!url) continue;
      const m = await api('POST', '/api/media/from-url', token, { url, ...(source ? { source } : {}) });
      if (m.ok) {
        const media = m.body?.media ?? m.body;
        if (media?.id) return media.id;
      }
    }
  } catch { /* 外部源不稳，静默跳过 */ }
  return null;
}

async function main() {
  const users = (await api('GET', '/api/admin/users', AK)).body?.users ?? [];
  const idByHandle = new Map(users.map((u) => [u.handle, u.id]));

  for (const it of IDENTITY) {
    const userId = idByHandle.get(it.handle);
    if (!userId) { console.log(`  跳过 @${it.handle}（世界里无此号）`); continue; }
    const login = await api('POST', '/api/admin/login-as', AK, { userId });
    if (!login.ok) { console.log(`  @${it.handle} login-as 失败 ${login.status}`); continue; }
    const token = login.body.token;

    const avatarId = await grabImage(token, it.avatar);
    const bannerId = await grabImage(token, it.banner);

    const patch = { bio: it.bio, verified: it.verified };
    if (avatarId) patch.avatarMediaId = avatarId;
    if (bannerId) patch.bannerMediaId = bannerId;
    const up = await api('PATCH', '/api/users/me', token, patch);
    const mark = up.ok ? '✓' : `✗(${up.status})`;
    console.log(`  @${it.handle} ${mark} 认证=${it.verified} 头像=${avatarId ? 'ok' : '—'} 横幅=${bannerId ? 'ok' : '—'}`);
  }
  console.log('\n身份设置完成。');
}

main().catch((e) => { console.error('失败：', e.message ?? e); process.exit(1); });
