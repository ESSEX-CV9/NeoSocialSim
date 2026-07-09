import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';

/**
 * 派系与对立面板（docs/editor-redesign.md §7）：编辑世界的派系对立表 rivals.json——
 * 每个圈子（faction）跟哪些圈子互为对家，决定"谁的帖戳到谁"（立场门里对家话题只能踩）。
 * 派系名沿用角色档案的圈子标签（factions）；本面板列出用到的圈子 + 对立表里出现的圈子，逐个编辑对家。
 * 对立通常是相互的（A 视 B 为对家、B 也视 A），「补齐对称」一键把单向对立补成双向。
 */

const btn = 'px-2 py-0.5 rounded border cursor-pointer text-xs disabled:opacity-40 disabled:cursor-default';

export function FactionsPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const { profiles } = useNpcProfiles();
  const [rivals, setRivals] = useState<Record<string, string[]> | null>(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newFaction, setNewFaction] = useState('');
  const [rivalDraft, setRivalDraft] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/factions`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const d = (await r.json()) as { rivals?: Record<string, string[]> };
      setRivals(d.rivals ?? {});
      setDirty(false);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    void reload();
    void reloadNpcProfiles();
  }, [reload]);

  // 角色档案里用到的圈子（供派系名建议 + 展示未建对立的圈子）。
  const usedFactions = useMemo(() => {
    const s = new Set<string>();
    for (const p of profiles ?? []) for (const f of p.factions ?? []) s.add(f);
    return s;
  }, [profiles]);

  // 展示的派系 = 对立表里的键 ∪ 对家值 ∪ 角色用到的圈子。
  const factions = useMemo(() => {
    const s = new Set<string>(usedFactions);
    for (const [k, v] of Object.entries(rivals ?? {})) { s.add(k); for (const r of v) s.add(r); }
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [rivals, usedFactions]);

  if (!rivals) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载派系对立表…'}</div>;

  const setR = (next: Record<string, string[]>): void => { setRivals(next); setDirty(true); };
  const addRival = (faction: string, rivalRaw: string): void => {
    const rival = rivalRaw.trim();
    if (!rival || rival === faction) return;
    const cur = rivals[faction] ?? [];
    if (cur.includes(rival)) return;
    setR({ ...rivals, [faction]: [...cur, rival] });
    setRivalDraft((d) => ({ ...d, [faction]: '' }));
  };
  const removeRival = (faction: string, rival: string): void => {
    const cur = (rivals[faction] ?? []).filter((r) => r !== rival);
    const next = { ...rivals };
    if (cur.length) next[faction] = cur; else delete next[faction];
    setR(next);
  };
  const addFaction = (): void => {
    const f = newFaction.trim();
    if (!f) return;
    if (!(f in rivals)) setR({ ...rivals, [f]: [] });
    setNewFaction('');
  };
  /** 补齐对称：任一 A→B 的对立都补上 B→A。 */
  const symmetrize = (): void => {
    const next: Record<string, string[]> = Object.fromEntries(Object.entries(rivals).map(([k, v]) => [k, [...v]]));
    for (const [a, list] of Object.entries(rivals)) {
      for (const b of list) {
        next[b] = next[b] ?? [];
        if (!next[b]!.includes(a)) next[b]!.push(a);
      }
    }
    setR(next);
  };
  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      // 只存有对家的派系（空列表不落盘，保持文件干净）。
      const payload: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(rivals)) if (v.length) payload[k] = v;
      const r = await fetch(`${backend}/api/factions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rivals: payload }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setErr(j.error ?? `保存失败 ${r.status}`);
        return;
      }
      const d = (await r.json()) as { rivals?: Record<string, string[]> };
      setRivals(d.rivals ?? {});
      setDirty(false);
      setErr(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-sword-line text-(--blue)" />
        <span className="font-semibold">派系与对立</span>
        <span className="text-(--dim)">{factions.length} 个圈子</span>
        <button
          onClick={symmetrize}
          {...infoOn('把单向对立补成双向：任一 A 视 B 为对家，就补上 B 也视 A 为对家。')}
          className={`${btn} border-(--border) text-(--dim) hover:text-(--text) ml-auto`}
        >
          <i className="ri-links-line" /> 补齐对称
        </button>
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className={`${btn} ${dirty ? 'border-(--blue) text-(--blue) hover:bg-[#15202b]' : 'border-(--border) text-(--dim)'}`}
        >
          <i className="ri-save-line" /> {saving ? '保存中…' : dirty ? '保存' : '已保存'}
        </button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--pink) text-xs">{err}</p>}

      <div className="flex-1 overflow-y-auto p-3">
        <p className="text-[11px] text-(--dim) mb-2 leading-relaxed">
          派系名用角色档案里的圈子标签。对家决定立场门：对家圈子的话题只能踩、同圈子的只能友好聊。
          <br />未设置对立表时模拟器用内置默认；保存后以这里为准。
        </p>
        <datalist id="faction-suggest">
          {factions.map((f) => <option key={f} value={f} />)}
        </datalist>

        {factions.length === 0 && (
          <p className="text-xs text-(--dim) py-4">还没有圈子。先在角色的「数值」页给角色填圈子标签，或在下方添加一个派系。</p>
        )}

        <div className="flex flex-col gap-1.5">
          {factions.map((f) => {
            const list = rivals[f] ?? [];
            const inProfiles = usedFactions.has(f);
            return (
              <div key={f} className="border border-(--border) rounded-md bg-(--panel2) px-2.5 py-2">
                <div className="flex items-center gap-1.5 mb-1.5">
                  <i className="ri-group-line text-(--dim) text-[13px]" />
                  <span className="text-xs font-semibold">{f}</span>
                  {!inProfiles && <span className="text-[10px] text-(--dim)" title="没有角色属于这个圈子（只在对立表里出现）">无角色</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-(--dim)">对家</span>
                  {list.length === 0 && <span className="text-[11px] text-(--dim) italic">（无——不与任何圈子对立）</span>}
                  {list.map((r) => (
                    <span key={r} className="flex items-center gap-1 bg-(--chip) border border-(--border) rounded px-1.5 py-0.5 text-[11px]">
                      {r}
                      <button onClick={() => removeRival(f, r)} className="text-(--dim) hover:text-(--pink) cursor-pointer" title="移除">
                        <i className="ri-close-line" />
                      </button>
                    </span>
                  ))}
                  <input
                    list="faction-suggest"
                    value={rivalDraft[f] ?? ''}
                    onChange={(e) => setRivalDraft((d) => ({ ...d, [f]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') addRival(f, rivalDraft[f] ?? ''); }}
                    placeholder="+ 对家圈子"
                    spellCheck={false}
                    className="w-28 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 text-[11px] outline-none focus:border-(--blue)"
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 mt-3">
          <input
            value={newFaction}
            onChange={(e) => setNewFaction(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addFaction(); }}
            placeholder="添加一个派系（一般不用——派系来自角色圈子标签）"
            spellCheck={false}
            className="flex-1 bg-(--panel) border border-(--border) rounded px-2 py-1 text-xs outline-none focus:border-(--blue)"
          />
          <button onClick={addFaction} disabled={!newFaction.trim()} className={`${btn} border-(--border) text-(--dim) hover:text-(--text)`}>
            <i className="ri-add-line" /> 添加
          </button>
        </div>
      </div>
    </div>
  );
}
