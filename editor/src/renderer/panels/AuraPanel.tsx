import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuraTier, PlayerFactVisibility, PlayerProfile } from '@socialsim/shared';
import { Button, IconButton, Chip, Checkbox, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';
import { currentSiteOrigin } from '../state/site-url.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { IdentityTab } from './npc/IdentityTab.js';

/**
 * 真人玩家面板：一处管真人玩家的账号与在世界里的存在（design.md「拟真性防护」+ docs/m5-player-presence.md §2.5）。
 * 三层：
 *  · 账号台——列出账号（默认只显真人 is_bot=0）、建真人号、以某号免密登录进网站去玩（「进去玩」）、改网站资料（昵称/头像/认证/粉丝数）。
 *  · 光环档位（写世界文件 aura.json，opt-in）：世界怎么对待他发的帖（现实/温和/主角三档，只有引擎读、不进提示词；未加入光环册的号引擎不理会其帖）。
 *  · 设定档（写世界文件 players/<handle>/profile.yaml）：他在这个世界里是谁——喂剧情 agent 与 NPC 备料（经 CA 按层级筛）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；账号台/光环/设定档逻辑复用。
 */

const TIER_VALUES: AuraTier[] = ['realistic', 'gentle', 'protagonist'];
const VIS_VALUES: PlayerFactVisibility[] = ['common', 'insider', 'private'];

interface Account {
  id: number;
  handle: string;
  displayName: string;
  isBot: boolean;
}

/** 一行档案编辑（懒加载，展开时从后端拉 profile.yaml）。 */
function ProfileEditor({ backend, handle }: { backend: string; handle: string }) {
  const { t } = useI18n();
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

  if (!profile) return <div className="text-[11px] text-(--text-dim) py-1">{t('aura.profile.loading')}</div>;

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
      if (!r.ok) { setErr(t('aura.profile.saveFail', { status: r.status })); return; }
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
        <span className="text-(--text-dim)">{t('aura.profile.nameLabel')}</span>
        <input
          value={profile.name ?? ''}
          onChange={(e) => set({ ...profile, name: e.target.value })}
          placeholder={t('aura.profile.namePh')}
          className="ui-input w-full mt-0.5"
        />
      </label>
      <label className="block text-[11px]">
        <span className="text-(--text-dim)">{t('aura.profile.personaLabel')}</span>
        <textarea
          value={profile.persona ?? ''}
          onChange={(e) => set({ ...profile, persona: e.target.value })}
          placeholder={t('aura.profile.personaPh')}
          spellCheck={false}
          className="ui-input w-full mt-0.5 h-20 resize-y"
        />
      </label>
      <div className="text-[11px]">
        <div className="flex items-center gap-1.5 mb-1">
          <span className="text-(--text-dim)">{t('aura.profile.facts')}</span>
          <Button
            size="sm"
            icon="ri-add-line"
            className="ml-auto"
            onClick={() => set({ ...profile, facts: [...facts, { text: '', visibility: 'common' }] })}
          >
            {t('aura.profile.addFact')}
          </Button>
        </div>
        <div className="flex flex-col gap-1">
          {facts.map((f, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input
                value={f.text}
                onChange={(e) => { const next = [...facts]; next[i] = { ...f, text: e.target.value }; set({ ...profile, facts: next }); }}
                placeholder={t('aura.profile.factPh')}
                className="ui-input flex-1"
              />
              <select
                value={f.visibility}
                onChange={(e) => { const next = [...facts]; next[i] = { ...f, visibility: e.target.value as PlayerFactVisibility }; set({ ...profile, facts: next }); }}
                {...infoOn(t(`aura.vis.${f.visibility}.hint`))}
                className="ui-input cursor-pointer"
              >
                {VIS_VALUES.map((v) => <option key={v} value={v}>{t(`aura.vis.${v}.label`)}</option>)}
              </select>
              <IconButton
                icon="ri-close-line"
                onClick={() => set({ ...profile, facts: facts.filter((_, j) => j !== i) })}
                {...infoOn(t('aura.profile.removeFact'))}
              />
            </div>
          ))}
          {facts.length === 0 && <span className="text-(--text-faint) italic">{t('aura.profile.noFacts')}</span>}
        </div>
      </div>
      {err && <p className="text-(--crit) text-[11px]">{err}</p>}
      {dirty && (
        <Button variant="primary" size="sm" icon="ri-save-line" className="self-start" onClick={() => void save()} disabled={saving}>
          {saving ? t('aura.profile.saving') : t('aura.profile.save')}
        </Button>
      )}
    </div>
  );
}

/** 改某账号密码（内联展开）：输入新密码（≥6 位）→ 代理 admin 绝对写入。 */
function PasswordEditor({ backend, userId, onDone }: { backend: string; userId: number; onDone: () => void }) {
  const { t } = useI18n();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (): Promise<void> => {
    if (pw.length < 6) { setMsg({ ok: false, text: t('aura.password.min') }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/players/${userId}/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } | string };
        const em = typeof j.error === 'string' ? j.error : j.error?.message;
        setMsg({ ok: false, text: em ?? t('aura.password.fail', { status: r.status }) });
        return;
      }
      setPw('');
      setMsg({ ok: true, text: t('aura.password.done') });
    } catch (e) {
      setMsg({ ok: false, text: String(e instanceof Error ? e.message : e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 border-l-2 border-(--border) pl-2 py-1">
      <input
        type="password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        placeholder={t('aura.password.ph')}
        className="ui-input w-56"
        onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
      />
      <Button size="sm" variant="primary" disabled={busy || pw.length < 6} onClick={() => void submit()}>
        {busy ? t('aura.password.saving') : t('aura.password.save')}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>{t('aura.password.close')}</Button>
      {msg && <span className={`text-[11px] ${msg.ok ? 'text-(--good)' : 'text-(--crit)'}`}>{msg.text}</span>}
    </div>
  );
}

/** 建真人账号表单：handle / 昵称 / 密码（可留空自动生成）。建成即回调刷新，并回显密码。 */
function CreatePlayer({ backend, onCreated }: { backend: string; onCreated: (handle: string) => void }) {
  const { t } = useI18n();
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
        setErr(msg ?? t('aura.create.fail', { status: r.status }));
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
      <div className="text-xs font-semibold mb-1.5">{t('aura.create.title')}</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder={t('aura.create.handlePh')} spellCheck={false} className="ui-input w-40" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('aura.create.namePh')} className="ui-input w-32" />
        <input value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('aura.create.passwordPh')} spellCheck={false} className="ui-input w-44" />
        <Button variant="primary" size="sm" icon="ri-user-add-line" onClick={() => void create()} disabled={busy || !handle.trim() || !name.trim()}>
          {busy ? t('aura.create.creating') : t('aura.create.create')}
        </Button>
      </div>
      {err && <p className="text-(--crit) text-[11px] mt-1">{err}</p>}
      {result && (
        <p className="text-[11px] text-(--text-dim) mt-1.5">
          {t('aura.create.done.prefix')}
          <span className="font-mono text-(--text)">@{result.handle}</span>
          {t('aura.create.done.mid')}
          <span className="font-mono text-(--text) ml-1 select-all">{result.password}</span>
          {t('aura.create.done.suffix')}
        </p>
      )}
    </div>
  );
}

export function AuraPanel(_props: PanelProps) {
  const { t } = useI18n();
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
  const [expandedPassword, setExpandedPassword] = useState<string | null>(null);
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

  // 切活动世界：未保存的光环改动属于旧世界，若留着 dirtyRef 会挡住刷新、保存时写进新世界的 aura.json。
  // 故切世界即丢弃未保存改动并重拉新世界的档位。
  useEffect(() => {
    setDirty(false);
    dirtyRef.current = false;
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world.id]);

  if (!entries) return <div className="p-3 text-xs text-(--text-dim)">{err ?? t('aura.loading')}</div>;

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
      if (!r.ok) { setErr(t('aura.err.loginTicket', { status: r.status })); return; }
      const { token } = (await r.json()) as { token?: string };
      if (!token) { setErr(t('aura.err.loginTicket', { status: 502 })); return; }
      // 网站在哪按「后端托管前端」开关现算——后端不掺和（见 state/site-url.ts）。
      const origin = await currentSiteOrigin();
      await window.editor.openExternal(`${origin}/#login=${encodeURIComponent(token)}`);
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
        setErr(j.error ?? t('aura.err.saveFail', { status: r.status }));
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
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md text-xs">
        <i className="ri-user-star-line text-(--accent)" />
        <span className="font-semibold">{t('aura.title')}</span>
        <span className="text-(--text-dim)">{t('aura.realCount', { n: realCount })}</span>
        <Checkbox className="ml-2 text-(--text-dim)" checked={showAll} onChange={setShowAll}>{t('aura.includeNpc')}</Checkbox>
        <Button
          variant={dirty ? 'primary' : 'ghost'}
          size="sm"
          icon="ri-save-line"
          className="ml-auto"
          onClick={() => void save()}
          disabled={!dirty || saving}
        >
          {saving ? t('aura.saving') : dirty ? t('aura.save') : t('aura.saved')}
        </Button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--crit) text-xs">{err}</p>}

      <div className="flex-1 overflow-y-auto p-3">
        <p className="text-[11px] text-(--text-dim) mb-2 leading-relaxed">
          {t('aura.intro.lead')}
          <b>{t('aura.intro.play')}</b>{t('aura.intro.playDesc')}
          <b>{t('aura.intro.edit')}</b>{t('aura.intro.editDesc')}
          <b>{t('aura.intro.aura')}</b>{t('aura.intro.auraDesc')}
          <b>{t('aura.intro.sheet')}</b>{t('aura.intro.sheetDesc')}
        </p>

        {handles.length === 0 && (
          <p className="text-xs text-(--text-dim) py-4">{t('aura.emptyHint')}</p>
        )}

        <div className="flex flex-col gap-1.5">
          {handles.map((h) => {
            const acct = acctByHandle.get(h);
            const inAura = h in entries;
            return (
              <div key={h} className="border border-(--border) rounded-[10px] bg-(--surface) px-2.5 py-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono">@{acct?.handle ?? h}</span>
                  {acct && <span className="text-[11px] text-(--text-dim)">{acct.displayName}</span>}
                  {acct?.isBot && <Chip>{t('aura.npc')}</Chip>}
                  {!acct && (
                    <span {...infoOn(t('aura.noAccount.info'))}>
                      <Chip tone="warn">{t('aura.noAccount')}</Chip>
                    </span>
                  )}

                  {acct && (
                    <Button size="sm" icon="ri-login-box-line" onClick={() => void playPlay(acct.id)} {...infoOn(t('aura.play.info'))}>
                      {t('aura.play')}
                    </Button>
                  )}
                  {acct && (
                    <Button size="sm" icon="ri-id-card-line" onClick={() => setExpandedIdentity(expandedIdentity === h ? null : h)}>
                      {t('aura.editProfile')}
                    </Button>
                  )}
                  {acct && (
                    <Button size="sm" icon="ri-lock-password-line" onClick={() => setExpandedPassword(expandedPassword === h ? null : h)} {...infoOn(t('aura.password.info'))}>
                      {t('aura.password')}
                    </Button>
                  )}

                  {inAura ? (
                    <select
                      value={entries[h]}
                      onChange={(e) => setEntry({ ...entries, [h]: e.target.value as AuraTier })}
                      {...infoOn(t(`aura.tier.${entries[h]}.hint`))}
                      className="ui-input ml-auto cursor-pointer"
                    >
                      {TIER_VALUES.map((v) => <option key={v} value={v}>{t(`aura.tier.${v}.label`)}</option>)}
                    </select>
                  ) : (
                    <Button
                      size="sm"
                      icon="ri-magic-line"
                      className="ml-auto"
                      onClick={() => setEntry({ ...entries, [h]: 'realistic' })}
                      {...infoOn(t('aura.addAura.info'))}
                    >
                      {t('aura.addAura')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    icon="ri-file-user-line"
                    onClick={() => setExpandedProfile(expandedProfile === h ? null : h)}
                    {...infoOn(t('aura.sheet.info'))}
                  >
                    {t('aura.sheet')}
                  </Button>
                  {inAura && (
                    <IconButton
                      icon="ri-close-line"
                      onClick={() => { const next = { ...entries }; delete next[h]; setEntry(next); }}
                      {...infoOn(t('aura.removeAura.info'))}
                    />
                  )}
                </div>
                {acct && expandedIdentity === h && (
                  <div className="mt-1.5 border-l-2 border-(--border) pl-1">
                    <IdentityTab userId={acct.id} handle={acct.handle} worldId={world.id || null} />
                  </div>
                )}
                {acct && expandedPassword === h && (
                  <PasswordEditor backend={backend} userId={acct.id} onDone={() => setExpandedPassword(null)} />
                )}
                {expandedProfile === h && <ProfileEditor backend={backend} handle={h} />}
              </div>
            );
          })}
        </div>

        <CreatePlayer backend={backend} onCreated={() => void refresh()} />

        <div className="mt-4 border-t border-(--border) pt-2 text-[11px] text-(--text-dim) leading-relaxed">
          <div className="font-semibold text-(--text) mb-1">{t('aura.tiers.title')}</div>
          {TIER_VALUES.map((v) => (
            <div key={v} className="mb-0.5"><span className="text-(--text)">{t(`aura.tier.${v}.label`)}</span>{t('aura.tiers.sep')}{t(`aura.tier.${v}.hint`)}</div>
          ))}
          <div className="mt-1.5">{t('aura.autoDirector')}</div>
        </div>
      </div>
    </div>
  );
}
