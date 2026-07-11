import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuraTier, PlayerFactVisibility, PlayerProfile } from '@socialsim/shared';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { IdentityTab } from './npc/IdentityTab.js';

/**
 * 真人玩家面板：一处管真人玩家的账号与在世界里的存在（design.md「拟真性防护」+ docs/m5-player-presence.md §2.5）。
 * 三层：
 *  · 账号台——列出账号（默认只显真人 is_bot=0）、建真人号、以某号免密登录进网站去玩（「进去玩」）、改网站资料（昵称/头像/认证/粉丝数）。
 *  · 光环档位（写世界文件 aura.json，opt-in）：世界怎么对待他发的帖（现实/温和/主角三档，只有引擎读、不进提示词；未加入光环册的号引擎不理会其帖）。
 *  · 设定档（写世界文件 players/<handle>/profile.yaml）：他在这个世界里是谁——喂剧情 agent 与 NPC 备料（经 CA 按层级筛）。
 */

const btn = 'px-2 py-0.5 rounded border cursor-pointer text-xs disabled:opacity-40 disabled:cursor-default';
const field = 'bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 text-xs outline-none focus:border-(--blue)';

const TIERS: { value: AuraTier; label: string; hint: string }[] = [
  { value: 'realistic', label: '现实模式', hint: '像现实一样：没什么粉丝的帖最多 0–2 个零星反应，大多没人理。' },
  { value: 'gentle', label: '温和关注', hint: '几个 NPC 会注意到、来回几句，比现实热闹但不捧场。' },
  { value: 'protagonist', label: '主角光环', hint: '你是主角：NPC 主动来互动，帖子底下能聊起来。' },
];

const VIS: { value: PlayerFactVisibility; label: string; hint: string }[] = [
  { value: 'common', label: '世界常识', hint: '谁都可以知道（公开身份、圈内名声）。' },
  { value: 'insider', label: '熟人才知道', hint: 'NPC 只有确实与你相识时才会知道（CA 按关系判定）。' },
  { value: 'private', label: '私密', hint: '只用来引导检索，事实本身绝不会写进 NPC 看到的材料。' },
];

interface Account {
  id: number;
  handle: string;
  displayName: string;
  isBot: boolean;
}

/** 一行档案编辑（懒加载，展开时从后端拉 profile.yaml）。 */
function ProfileEditor({ backend, handle }: { backend: string; handle: string }) {
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch(`${backend}/api/player-profile/${encodeURIComponent(handle)}`);
        setProfile(r.ok ? ((await r.json()) as PlayerProfile) : {});
      } catch {
        setProfile({});
      }
    })();
  }, [backend, handle]);

  if (!profile) return <div className="text-[11px] text-(--dim) py-1">加载档案…</div>;

  const set = (next: PlayerProfile): void => { setProfile(next); setDirty(true); };
  const facts = profile.facts ?? [];
  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const r = await fetch(`${backend}/api/player-profile/${encodeURIComponent(handle)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profile),
      });
      if (!r.ok) { setErr(`保存失败 ${r.status}`); return; }
      setProfile((await r.json()) as PlayerProfile);
      setDirty(false);
      setErr(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-1.5 flex flex-col gap-1.5 border-l-2 border-(--border) pl-2.5">
      <label className="block text-[11px]">
        <span className="text-(--dim)">世界里的称呼</span>
        <input
          value={profile.name ?? ''}
          onChange={(e) => set({ ...profile, name: e.target.value })}
          placeholder="缺省用账号昵称"
          className="w-full mt-0.5 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 outline-none focus:border-(--blue)"
        />
      </label>
      <label className="block text-[11px]">
        <span className="text-(--dim)">设定正文（他在这个世界里是谁）</span>
        <textarea
          value={profile.persona ?? ''}
          onChange={(e) => set({ ...profile, persona: e.target.value })}
          placeholder="背景、圈内位置、性格面貌……喂给剧情 agent 与 NPC 备料，不会原样贴给别的账号。"
          spellCheck={false}
          className="w-full mt-0.5 bg-(--panel) border border-(--border) rounded px-1.5 py-1 outline-none focus:border-(--blue) h-20 resize-y"
        />
      </label>
      <div className="text-[11px]">
        <div className="flex items-center gap-1.5 mb-1">
          <span className="text-(--dim)">分层事实</span>
          <button
            onClick={() => set({ ...profile, facts: [...facts, { text: '', visibility: 'common' }] })}
            className={`${btn} border-(--border) text-(--dim) hover:text-(--text) ml-auto`}
          >
            <i className="ri-add-line" /> 加一条
          </button>
        </div>
        <div className="flex flex-col gap-1">
          {facts.map((f, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input
                value={f.text}
                onChange={(e) => { const next = [...facts]; next[i] = { ...f, text: e.target.value }; set({ ...profile, facts: next }); }}
                placeholder="一条关于他的事实"
                className="flex-1 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 outline-none focus:border-(--blue)"
              />
              <select
                value={f.visibility}
                onChange={(e) => { const next = [...facts]; next[i] = { ...f, visibility: e.target.value as PlayerFactVisibility }; set({ ...profile, facts: next }); }}
                {...infoOn(VIS.find((v) => v.value === f.visibility)?.hint ?? '')}
                className="bg-(--panel) border border-(--border) rounded px-1 py-0.5 outline-none focus:border-(--blue) cursor-pointer"
              >
                {VIS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
              <button onClick={() => set({ ...profile, facts: facts.filter((_, j) => j !== i) })} className="text-(--dim) hover:text-(--pink) cursor-pointer" title="删除">
                <i className="ri-close-line" />
              </button>
            </div>
          ))}
          {facts.length === 0 && <span className="text-(--dim) italic">（没有分层事实——只靠设定正文）</span>}
        </div>
      </div>
      {err && <p className="text-(--pink) text-[11px]">{err}</p>}
      {dirty && (
        <button onClick={() => void save()} disabled={saving} className={`${btn} self-start border-(--blue) text-(--blue) hover:bg-[#15202b]`}>
          <i className="ri-save-line" /> {saving ? '保存中…' : '保存档案'}
        </button>
      )}
    </div>
  );
}

/** 建真人账号表单：handle / 昵称 / 密码（可留空自动生成）。建成即回调刷新，并回显密码。 */
function CreatePlayer({ backend, onCreated }: { backend: string; onCreated: (handle: string) => void }) {
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ handle: string; password: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const create = async (): Promise<void> => {
    const h = handle.trim().replace(/^@/, '');
    if (!h || !name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`${backend}/api/players`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: h, displayName: name.trim(), ...(password ? { password } : {}) }),
      });
      const d = (await r.json().catch(() => ({}))) as { handle?: string; password?: string; error?: { message?: string } | string };
      if (!r.ok) {
        const msg = typeof d.error === 'string' ? d.error : d.error?.message;
        setErr(msg ?? `建号失败 ${r.status}`);
        return;
      }
      setResult({ handle: d.handle ?? h, password: d.password ?? '' });
      setHandle(''); setName(''); setPassword('');
      onCreated(d.handle ?? h);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 border-t border-(--border) pt-3">
      <div className="text-xs font-semibold mb-1.5">新建真人账号</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="handle（字母数字下划线）" spellCheck={false} className={`${field} w-40`} />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="昵称" className={`${field} w-32`} />
        <input value={password} onChange={(e) => setPassword(e.target.value)} placeholder="密码（留空自动生成）" spellCheck={false} className={`${field} w-44`} />
        <button onClick={() => void create()} disabled={busy || !handle.trim() || !name.trim()} className={`${btn} border-(--blue) text-(--blue) hover:bg-[#15202b]`}>
          <i className="ri-user-add-line" /> {busy ? '建号中…' : '建号'}
        </button>
      </div>
      {err && <p className="text-(--pink) text-[11px] mt-1">{err}</p>}
      {result && (
        <p className="text-[11px] text-(--dim) mt-1.5">
          已建 <span className="font-mono text-(--text)">@{result.handle}</span>，密码
          <span className="font-mono text-(--text) ml-1 select-all">{result.password}</span>
          （记下来——用「进去玩」免密登录，也可用它在网站登录框登录）。
        </p>
      )}
    </div>
  );
}

export function AuraPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const world = useActiveWorld();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [entries, setEntries] = useState<Record<string, AuraTier> | null>(null);
  const [profileHandles, setProfileHandles] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [expandedProfile, setExpandedProfile] = useState<string | null>(null);
  const [expandedIdentity, setExpandedIdentity] = useState<string | null>(null);
  // 后台刷新读当前 dirty，避免闭包捕获旧值把「未保存的光环改动」冲掉。
  const dirtyRef = useRef(false);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  /** 拉取最新账号/档案/光环。账号与设定档列表随时覆盖（只读展示）；光环册只在没有未保存改动时才用服务端值覆盖。 */
  const refresh = useCallback(async () => {
    try {
      const [playersRes, auraRes, listRes] = await Promise.all([
        fetch(`${backend}/api/players`),
        fetch(`${backend}/api/aura-config`),
        fetch(`${backend}/api/player-profiles`),
      ]);
      if (playersRes.ok) {
        const { users } = (await playersRes.json()) as { users?: Account[] };
        setAccounts((users ?? []).map((u) => ({ id: u.id, handle: u.handle, displayName: u.displayName, isBot: !!u.isBot })));
      }
      if (listRes.ok) {
        const { handles } = (await listRes.json()) as { handles?: string[] };
        setProfileHandles(handles ?? []);
      }
      if (auraRes.ok && !dirtyRef.current) {
        const aura = (await auraRes.json()) as { entries?: Record<string, AuraTier> };
        setEntries({ ...(aura.entries ?? {}) });
      }
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  // 首次加载 + 自动同步：窗口重新获得焦点（从浏览器切回来）立即刷新，另每 10 秒轮询兜底。
  useEffect(() => {
    void refresh();
    const onFocus = (): void => void refresh();
    window.addEventListener('focus', onFocus);
    const id = setInterval(() => void refresh(), 10_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(id);
    };
  }, [refresh]);

  if (!entries) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载真人玩家…'}</div>;

  const setEntry = (next: Record<string, AuraTier>): void => { setEntries(next); setDirty(true); };

  // 行 = 账号（默认只显真人）∪ 有光环/设定档但无账号的 handle（始终列出）。按 handle 排序。
  const acctByHandle = new Map(accounts.map((a) => [a.handle.toLowerCase(), a]));
  const rowHandles = new Set<string>();
  for (const a of accounts) if (showAll || !a.isBot) rowHandles.add(a.handle.toLowerCase());
  for (const h of Object.keys(entries)) rowHandles.add(h.toLowerCase());
  for (const h of profileHandles) rowHandles.add(h.toLowerCase());
  const handles = [...rowHandles].sort((a, b) => a.localeCompare(b));

  const playPlay = async (id: number): Promise<void> => {
    try {
      const r = await fetch(`${backend}/api/players/${id}/login-ticket`, { method: 'POST' });
      if (!r.ok) { setErr(`取登录票失败 ${r.status}`); return; }
      const { url } = (await r.json()) as { url?: string };
      if (url) await window.editor.openExternal(url);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const r = await fetch(`${backend}/api/aura-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setErr(j.error ?? `保存失败 ${r.status}`);
        return;
      }
      const d = (await r.json().catch(() => ({}))) as { entries?: Record<string, AuraTier> };
      if (d.entries) setEntries({ ...d.entries });
      setDirty(false);
      setErr(null);
    } finally {
      setSaving(false);
    }
  };

  const realCount = accounts.filter((a) => !a.isBot).length;

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-user-star-line text-(--blue)" />
        <span className="font-semibold">真人玩家</span>
        <span className="text-(--dim)">{realCount} 个真人号</span>
        <label className="ml-2 flex items-center gap-1 text-(--dim) cursor-pointer">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> 含 NPC
        </label>
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className={`${btn} ml-auto ${dirty ? 'border-(--blue) text-(--blue) hover:bg-[#15202b]' : 'border-(--border) text-(--dim)'}`}
        >
          <i className="ri-save-line" /> {saving ? '保存中…' : dirty ? '保存光环' : '光环已保存'}
        </button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--pink) text-xs">{err}</p>}

      <div className="flex-1 overflow-y-auto p-3">
        <p className="text-[11px] text-(--dim) mb-2 leading-relaxed">
          真人账号一站管：<b>进去玩</b>用浏览器打开网站并以该号登录（免密）；<b>改资料</b>改网站上的昵称/头像/认证/粉丝数；
          <b>光环</b>控制世界有多捧他发的帖（opt-in，未加入的号引擎不理会其帖）；<b>设定档</b>写他在世界里是谁，喂剧情 agent 与 NPC。
        </p>

        {handles.length === 0 && (
          <p className="text-xs text-(--dim) py-4">还没有真人账号。下方「新建真人账号」建一个，或勾「含 NPC」查看全部账号。</p>
        )}

        <div className="flex flex-col gap-1.5">
          {handles.map((h) => {
            const acct = acctByHandle.get(h);
            const inAura = h in entries;
            return (
              <div key={h} className="border border-(--border) rounded-md bg-(--panel2) px-2.5 py-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono">@{acct?.handle ?? h}</span>
                  {acct && <span className="text-[11px] text-(--dim)">{acct.displayName}</span>}
                  {acct?.isBot && <span className="text-[10px] px-1 rounded bg-(--chip) text-(--dim)">NPC</span>}
                  {!acct && <span className="text-[10px] px-1 rounded bg-(--chip) text-(--dim)" title="光环册/设定档里有此 handle，但世界里没有对应账号">无账号</span>}

                  {acct && (
                    <button onClick={() => void playPlay(acct.id)} className={`${btn} border-(--green) text-(--green) hover:bg-[#12211a]`} title="用浏览器打开网站并以该号登录">
                      <i className="ri-login-box-line" /> 进去玩
                    </button>
                  )}
                  {acct && (
                    <button
                      onClick={() => setExpandedIdentity(expandedIdentity === h ? null : h)}
                      className={`${btn} border-(--border) text-(--dim) hover:text-(--text)`}
                    >
                      <i className="ri-id-card-line" /> 改资料
                    </button>
                  )}

                  {inAura ? (
                    <select
                      value={entries[h]}
                      onChange={(e) => setEntry({ ...entries, [h]: e.target.value as AuraTier })}
                      {...infoOn(TIERS.find((t) => t.value === entries[h])?.hint ?? '')}
                      className={`ml-auto ${field} cursor-pointer`}
                    >
                      {TIERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  ) : (
                    <button
                      onClick={() => setEntry({ ...entries, [h]: 'realistic' })}
                      className={`${btn} ml-auto border-(--border) text-(--dim) hover:text-(--text)`}
                      title="加入光环册后，世界才会对他发的帖有反应"
                    >
                      <i className="ri-magic-line" /> 加光环
                    </button>
                  )}
                  <button
                    onClick={() => setExpandedProfile(expandedProfile === h ? null : h)}
                    className={`${btn} border-(--border) text-(--dim) hover:text-(--text)`}
                    title="编辑设定档"
                  >
                    <i className="ri-file-user-line" /> 设定档
                  </button>
                  {inAura && (
                    <button
                      onClick={() => { const next = { ...entries }; delete next[h]; setEntry(next); }}
                      className="text-(--dim) hover:text-(--pink) cursor-pointer"
                      title="从光环册移除（账号与档案文件保留）"
                    >
                      <i className="ri-close-line" />
                    </button>
                  )}
                </div>
                {acct && expandedIdentity === h && (
                  <div className="mt-1.5 border-l-2 border-(--border) pl-1">
                    <IdentityTab userId={acct.id} handle={acct.handle} worldId={world.id || null} />
                  </div>
                )}
                {expandedProfile === h && <ProfileEditor backend={backend} handle={h} />}
              </div>
            );
          })}
        </div>

        <CreatePlayer backend={backend} onCreated={() => void refresh()} />

        <div className="mt-4 border-t border-(--border) pt-2 text-[11px] text-(--dim) leading-relaxed">
          <div className="font-semibold text-(--text) mb-1">光环三档</div>
          {TIERS.map((t) => (
            <div key={t.value} className="mb-0.5"><span className="text-(--text)">{t.label}</span>：{t.hint}</div>
          ))}
          <div className="mt-1.5">
            开了「自动导演」后，你的帖若真的火了（够多真人点赞回复），世界的总导演还可能把它捧成一个热门话题——罕见事件。
          </div>
        </div>
      </div>
    </div>
  );
}
