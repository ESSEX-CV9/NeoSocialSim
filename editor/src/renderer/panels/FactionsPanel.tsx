import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';

/**
 * 派系与对立面板（docs/editor-redesign.md §7）：编辑世界的派系对立表 rivals.json——
 * 每个圈子（faction）跟哪些圈子互为对家，决定"谁的帖戳到谁"（立场门里对家话题只能踩）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；对立表逻辑复用。
 */
export function FactionsPanel(_props: PanelProps) {
  const { t } = useI18n();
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

  if (!rivals) return <div className="p-3 text-xs text-(--text-dim)">{err ?? t('factions.loading')}</div>;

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
    // 删光对家不删派系——派系是独立概念（可被话题/受众引用），没有对家照样成立。删派系走显式入口。
    const cur = (rivals[faction] ?? []).filter((r) => r !== rival);
    setR({ ...rivals, [faction]: cur });
  };
  const removeFaction = (faction: string): void => {
    const next = { ...rivals };
    delete next[faction];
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
      // 原样落盘（含无对家的空派系）——空派系是有效实体，可被话题/受众引用，不因"没对家"被剔。
      const r = await fetch(`${backend}/api/factions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rivals }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        setErr(j.error ?? t('factions.saveFail', { status: r.status }));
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
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-sword-line text-(--accent)" />
        <span className="font-semibold">{t('factions.title')}</span>
        <span className="text-(--text-dim)">{t('factions.circleCount', { n: factions.length })}</span>
        <Button size="sm" icon="ri-links-line" className="ml-auto" onClick={symmetrize} {...infoOn(t('factions.symmetrize.info'))}>
          {t('factions.symmetrize')}
        </Button>
        <Button variant={dirty ? 'primary' : 'ghost'} size="sm" icon="ri-save-line" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? t('factions.saving') : dirty ? t('factions.save') : t('factions.saved')}
        </Button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--crit) text-xs">{err}</p>}

      <div className="flex-1 overflow-y-auto p-3">
        <p className="text-[11px] text-(--text-dim) mb-2 leading-relaxed">
          {t('factions.desc1')}
          <br />{t('factions.desc2')}
        </p>
        <datalist id="faction-suggest">
          {factions.map((f) => <option key={f} value={f} />)}
        </datalist>

        {factions.length === 0 && (
          <p className="text-xs text-(--text-dim) py-4">{t('factions.empty')}</p>
        )}

        <div className="flex flex-col gap-1.5">
          {factions.map((f) => {
            const list = rivals[f] ?? [];
            const inProfiles = usedFactions.has(f);
            return (
              <div key={f} className="border border-(--border) rounded-[10px] bg-(--surface) px-2.5 py-2">
                <div className="flex items-center gap-1.5 mb-1.5">
                  <i className="ri-group-line text-(--text-faint) text-[13px]" />
                  <span className="text-xs font-semibold">{f}</span>
                  {!inProfiles && <span className="text-[10px] text-(--text-faint)" title={t('factions.noChar.title')}>{t('factions.noChar')}</span>}
                  {f in rivals && (
                    <button onClick={() => removeFaction(f)} className="ml-auto text-(--text-faint) hover:text-(--crit) cursor-pointer" title={t('factions.removeFaction')}>
                      <i className="ri-delete-bin-line text-[12px]" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-(--text-dim)">{t('factions.rivals')}</span>
                  {list.length === 0 && <span className="text-[11px] text-(--text-faint) italic">{t('factions.noRivals')}</span>}
                  {list.map((r) => (
                    <span key={r} className="flex items-center gap-1 bg-(--card) border border-(--border) rounded px-1.5 py-0.5 text-[11px]">
                      {r}
                      <button onClick={() => removeRival(f, r)} className="text-(--text-faint) hover:text-(--crit) cursor-pointer" title={t('factions.remove')}>
                        <i className="ri-close-line" />
                      </button>
                    </span>
                  ))}
                  <input
                    list="faction-suggest"
                    value={rivalDraft[f] ?? ''}
                    onChange={(e) => setRivalDraft((d) => ({ ...d, [f]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') addRival(f, rivalDraft[f] ?? ''); }}
                    placeholder={t('factions.addRival.ph')}
                    spellCheck={false}
                    className="ui-input w-28 text-[11px] px-1.5 py-0.5"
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
            placeholder={t('factions.addFaction.ph')}
            spellCheck={false}
            className="ui-input flex-1"
          />
          <Button size="sm" icon="ri-add-line" onClick={addFaction} disabled={!newFaction.trim()}>
            {t('factions.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}
