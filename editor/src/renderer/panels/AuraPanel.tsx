import { useCallback, useEffect, useState } from 'react';
import type { AuraTier, PlayerFactVisibility, PlayerProfile } from '@socialsim/shared';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';

/**
 * 真人玩家面板（拟真性防护，design.md「拟真性防护」+ docs/m5-player-presence.md §2.5）：
 * 一处管真人玩家的两件事——
 *  · 光环档位（写世界文件 aura.json）：世界怎么对待他发的帖（现实/温和/主角三档，只有引擎读、不进提示词）。
 *  · 设定档（写世界文件 players/<handle>/profile.yaml）：他在这个世界里是谁——喂剧情 agent 与 NPC 互动备料
 *    （经 CA 按层级筛：world 常识 / insider 熟人才知道 / private 只引导不写出）。
 */

const btn = 'px-2 py-0.5 rounded border cursor-pointer text-xs disabled:opacity-40 disabled:cursor-default';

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

export function AuraPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [entries, setEntries] = useState<Record<string, AuraTier> | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [newHandle, setNewHandle] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [auraRes, listRes] = await Promise.all([
        fetch(`${backend}/api/aura-config`),
        fetch(`${backend}/api/player-profiles`),
      ]);
      if (!auraRes.ok) throw new Error(`backend ${auraRes.status}`);
      const aura = (await auraRes.json()) as { entries?: Record<string, AuraTier> };
      const merged = { ...(aura.entries ?? {}) };
      // 有档案但没在光环册里的玩家也列出来（默认现实档，展开可编档案）。
      if (listRes.ok) {
        const { handles } = (await listRes.json()) as { handles?: string[] };
        for (const h of handles ?? []) if (!(h in merged)) merged[h] = 'realistic';
      }
      setEntries(merged);
      setDirty(false);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => { void reload(); }, [reload]);

  if (!entries) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载真人玩家…'}</div>;

  const set = (next: Record<string, AuraTier>): void => { setEntries(next); setDirty(true); };
  const addHandle = (): void => {
    const h = newHandle.trim().replace(/^@/, '').toLowerCase();
    if (!h || h in entries) { setNewHandle(''); return; }
    set({ ...entries, [h]: 'realistic' });
    setNewHandle('');
    setExpanded(h);
  };
  const removeHandle = (h: string): void => {
    const next = { ...entries };
    delete next[h];
    set(next);
    if (expanded === h) setExpanded(null);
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
      const d = (await r.json()) as { entries?: Record<string, AuraTier> };
      // 保存后与档案列表再合并一次（有档无光环册的仍在列）。
      await reload();
      void d;
    } finally {
      setSaving(false);
    }
  };

  const handles = Object.keys(entries).sort((a, b) => a.localeCompare(b));

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-user-star-line text-(--blue)" />
        <span className="font-semibold">真人玩家</span>
        <span className="text-(--dim)">{handles.length} 人</span>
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
          真人玩家的两件事：<b>光环</b>控制世界有多捧他发的帖（只有引擎读、不告诉 NPC）；<b>设定档</b>写他在这个世界里是谁，
          喂给剧情 agent 与 NPC 互动备料——NPC 经 CA 按关系深浅只知道该知道的那部分。
        </p>

        {handles.length === 0 && (
          <p className="text-xs text-(--dim) py-4">还没有真人玩家。下方填一个 handle（你自己或其他真人玩家的账号）加进来。</p>
        )}

        <div className="flex flex-col gap-1.5">
          {handles.map((h) => (
            <div key={h} className="border border-(--border) rounded-md bg-(--panel2) px-2.5 py-2">
              <div className="flex items-center gap-2">
                <button onClick={() => setExpanded(expanded === h ? null : h)} className="text-(--dim) hover:text-(--text) cursor-pointer" title="编辑设定档">
                  <i className={expanded === h ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
                </button>
                <span className="text-xs font-mono">@{h}</span>
                <select
                  value={entries[h]}
                  onChange={(e) => set({ ...entries, [h]: e.target.value as AuraTier })}
                  {...infoOn(TIERS.find((t) => t.value === entries[h])?.hint ?? '')}
                  className="ml-auto bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 text-[11px] outline-none focus:border-(--blue) cursor-pointer"
                >
                  {TIERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <button onClick={() => removeHandle(h)} className="text-(--dim) hover:text-(--pink) cursor-pointer" title="从光环册移除（档案文件保留）">
                  <i className="ri-close-line" />
                </button>
              </div>
              {expanded === h && <ProfileEditor backend={backend} handle={h} />}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-1.5 mt-3">
          <input
            value={newHandle}
            onChange={(e) => setNewHandle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addHandle(); }}
            placeholder="+ 真人玩家 handle（不含 @）"
            spellCheck={false}
            className="flex-1 bg-(--panel) border border-(--border) rounded px-2 py-1 text-xs outline-none focus:border-(--blue)"
          />
          <button onClick={addHandle} disabled={!newHandle.trim()} className={`${btn} border-(--border) text-(--dim) hover:text-(--text)`}>
            <i className="ri-add-line" /> 添加
          </button>
        </div>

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
