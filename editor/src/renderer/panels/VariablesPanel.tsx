import { useEffect, useMemo, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { CharacterVariablesFile, VariableCard, VariableCardOverride, VariableValueSource } from '@socialsim/shared';
import type { PanelProps } from './types.js';
import { api } from './npc/ui.js';
import { infoOn } from '../state/info-store.js';
import { useVariables, reloadVariables } from '../state/variables-bus.js';
import { VariableCardEditor } from './variables/VariableCardEditor.js';
import { NewVariableModal } from './variables/NewVariableModal.js';
import { OverrideEditor } from './variables/OverrideEditor.js';
import { AccountPicker } from './variables/AccountPicker.js';
import { buildVarKnownRefs, unwrittenBandCount, type CardLite } from './variables/varcard-utils.js';

/**
 * 「变量」面板（设计 docs/m5-variable-cards.md §九，取代旧「参数」与「下行桥」两面板）：
 * 左列卡片清单（出厂组 / 本世界组，标类型/来源/"还有 N 档没写话术"）；右侧选中卡编辑器 = 定义 + 适用范围 + 每档话术，一次填完。
 * 出厂卡不可删（有世界覆盖时可清除覆盖）；自建世界卡可删。世界级补充说明放面板底部设置区。卡片数据走 variables-bus 与 NPC 变量页共用。
 */

function sourceOf(card: VariableCard | undefined): VariableValueSource {
  return card?.source === 'profile' || card?.source === 'relation' ? card.source : 'runtime';
}

export function VariablesPanel(_props: PanelProps) {
  const { t } = useI18n();
  const { view, error } = useVariables();
  const [sel, setSel] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newErr, setNewErr] = useState<string | null>(null);
  const [extraDraft, setExtraDraft] = useState<string | null>(null);
  const [extraMsg, setExtraMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<{ world: boolean; builtin: boolean }>({ world: false, builtin: false });

  useEffect(() => { void reloadVariables(); }, []);

  const items = useMemo(() => {
    if (!view) return [];
    const out: Array<{
      key: string; card: VariableCard; displayName: string; source: VariableValueSource;
      origin: 'global' | 'world'; hasWorldOverride: boolean; deletable: boolean; showAppliesTo: boolean; unwritten: number;
    }> = [];
    for (const key of Object.keys(view.global)) {
      const eff = view.world[key] ?? view.global[key]!;
      out.push({
        key, card: eff, displayName: eff.displayName ?? key, source: sourceOf(view.global[key]),
        origin: 'global', hasWorldOverride: key in view.world, deletable: key in view.world, showAppliesTo: false,
        unwritten: unwrittenBandCount(eff),
      });
    }
    for (const key of Object.keys(view.world)) {
      if (key in view.global) continue; // 出厂卡的世界级重写已并进出厂组
      const eff = view.world[key]!;
      out.push({
        key, card: eff, displayName: eff.displayName ?? key, source: sourceOf(eff),
        origin: 'world', hasWorldOverride: false, deletable: true, showAppliesTo: true,
        unwritten: unwrittenBandCount(eff),
      });
    }
    return out;
  }, [view]);

  const knownRefs = useMemo(() => {
    const lite: CardLite[] = items.map((it) => ({ key: it.key, displayName: it.displayName, kind: it.card.kind, source: it.source }));
    return buildVarKnownRefs(lite);
  }, [items]);

  const q = filter.trim().toLowerCase();
  const match = (x: { key: string; displayName: string }): boolean =>
    !q || x.displayName.toLowerCase().includes(q) || x.key.toLowerCase().includes(q);
  const builtinItems = items.filter((x) => x.origin === 'global' && match(x));
  const worldItems = items.filter((x) => x.origin === 'world' && match(x));
  // 本世界组排上面（作者自己的东西优先），内置组在下、可折叠。
  const cur = items.find((x) => x.key === sel) ?? worldItems[0] ?? builtinItems[0] ?? items[0];

  async function saveCard(key: string, card: VariableCard): Promise<string | null> {
    const res = await api(`/api/variables/${encodeURIComponent(key)}`, 'PUT', card);
    if (!res.ok) { const j = (await res.json().catch(() => ({}))) as { error?: string }; return j.error ?? t('variables.saveFail', { status: res.status }); }
    await reloadVariables();
    return null;
  }
  async function deleteCard(key: string): Promise<void> {
    await api(`/api/variables/${encodeURIComponent(key)}`, 'DELETE');
    if (sel === key) setSel(null);
    await reloadVariables();
  }

  async function saveExtra(): Promise<void> {
    const res = await api('/api/variables-extra', 'PUT', { extra: extraDraft ?? '' });
    setExtraMsg(res.ok ? t('variables.extra.saved') : t('variables.saveFail', { status: res.status }));
    await reloadVariables();
  }

  if (!view) return <div className="p-3 text-xs text-(--text-dim)">{error ?? t('variables.loading')}</div>;
  const worldExtra = extraDraft ?? view.extra.world;

  return (
    <div className="flex h-full min-h-0 text-(--text)">
      {/* 左：卡片清单 */}
      <div className="w-60 shrink-0 border-r border-(--border) bg-(--glass-2) backdrop-blur-md flex flex-col">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-(--border) text-xs">
          <i className="ri-stack-line text-(--accent)" />
          <span className="font-semibold">{t('variables.title')}</span>
          <span className="text-(--text-dim)">{items.length}</span>
          <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => { setNewErr(null); setNewOpen(true); }} {...infoOn(t('variables.new.info'))}>{t('variables.new')}</Button>
        </div>
        {error && <p className="px-3 py-1.5 text-(--crit) text-xs">{error}</p>}
        {newErr && <p className="px-3 py-1.5 text-(--crit) text-xs">{newErr}</p>}
        <div className="px-2 py-1.5 border-b border-(--border)">
          <input
            className="ui-input w-full text-xs"
            placeholder={t('variables.search.ph')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <div className="flex-1 overflow-y-auto">
          <CardGroup
            label={t('variables.group.world')} items={worldItems} curKey={cur?.key ?? null} onSelect={setSel}
            emptyHint={t('variables.group.world.empty')}
            collapsed={collapsed.world} onToggle={() => setCollapsed((c) => ({ ...c, world: !c.world }))}
          />
          <CardGroup
            label={t('variables.group.builtin')} items={builtinItems} curKey={cur?.key ?? null} onSelect={setSel}
            collapsed={collapsed.builtin} onToggle={() => setCollapsed((c) => ({ ...c, builtin: !c.builtin }))}
          />
        </div>
      </div>

      {/* 右：选中卡编辑 + 世界级补充说明 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-3 space-y-4">
        {cur ? (
          <>
            <VariableCardEditor
              key={cur.key}
              card={cur.card}
              origin={cur.origin}
              source={cur.source}
              knownRefs={knownRefs}
              showAppliesTo={cur.showAppliesTo}
              deletable={cur.deletable}
              onSave={(next) => saveCard(cur.key, next)}
              {...(cur.deletable ? { onDelete: () => deleteCard(cur.key) } : {})}
            />
            <PerCharacterSection varKey={cur.key} card={cur.card} />
          </>
        ) : (
          <div className="text-(--text-dim) text-sm p-4">{t('variables.empty')}</div>
        )}

        {/* 世界级补充说明 */}
        <div className="border-t border-(--border) pt-3">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.extra.header')}</span>
            <Button size="sm" icon="ri-save-line" className="ml-auto" onClick={() => void saveExtra()}>{t('variables.extra.save')}</Button>
            {extraMsg && <span className="text-[11px] text-(--text-dim)">{extraMsg}</span>}
          </div>
          <textarea className="ui-input w-full min-h-16 resize-y" placeholder={t('variables.extra.ph')} value={worldExtra} onChange={(e) => setExtraDraft(e.target.value)} />
          {view.extra.global.trim() && <div className="text-[11px] text-(--text-dim) mt-1">{t('variables.extra.globalPre')}{view.extra.global}</div>}
        </div>
      </div>

      {newOpen && (
        <NewVariableModal
          titleKey="variables.new.title"
          takenKeys={items.map((it) => it.key)}
          onCreate={(key, card) => {
            setNewOpen(false);
            void saveCard(key, card).then((err) => { setNewErr(err); if (!err) setSel(key); });
          }}
          onClose={() => setNewOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * 「按角色定制」区：选中一个变量，直接看到哪些角色定制了它、就地编辑、就地给新角色加定制。
 * 数据落各角色的 variables.json（与 NPC 设计器变量页同一份，两边都能到）。
 */
function PerCharacterSection({ varKey, card }: { varKey: string; card: VariableCard }) {
  const { t } = useI18n();
  const [files, setFiles] = useState<Record<string, CharacterVariablesFile> | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load(): Promise<void> {
    try {
      const r = await api('/api/npc-variables', 'GET');
      setFiles((await r.json().catch(() => ({}))) as Record<string, CharacterVariablesFile>);
    } catch {
      setFiles({});
    }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { setEditing(null); setErr(null); }, [varKey]);

  const withOverride = Object.entries(files ?? {}).filter(([, f]) => f.overrides && varKey in (f.overrides ?? {})).map(([h]) => h);

  /** 存/清某角色对本变量的定制：取该角色最新文件、只动这一个键、整文件写回。 */
  async function saveFor(handle: string, ov: VariableCardOverride | null): Promise<string | null> {
    const r = await api(`/api/npc-variables/${encodeURIComponent(handle)}`, 'GET');
    const file = (await r.json().catch(() => ({}))) as CharacterVariablesFile;
    const overrides = { ...(file.overrides ?? {}) };
    if (ov && Object.keys(ov).length) overrides[varKey] = ov; else delete overrides[varKey];
    const res = await api(`/api/npc-variables/${encodeURIComponent(handle)}`, 'PUT', { overrides, cards: file.cards ?? {}, extra: file.extra ?? '' });
    if (!res.ok) { const j = (await res.json().catch(() => ({}))) as { error?: string }; return j.error ?? t('npc.vars.saveFail', { status: res.status }); }
    await load();
    await reloadVariables();
    return null;
  }

  return (
    <div className="border-t border-(--border) pt-3 space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.percharacter.header')}</span>
        <Button size="sm" icon="ri-user-add-line" className="ml-auto" onClick={() => setPickOpen(true)} {...infoOn(t('variables.percharacter.info'))}>
          {t('variables.percharacter.add')}
        </Button>
      </div>
      {err && <div className="text-(--crit) text-[11px]">{err}</div>}
      {!withOverride.length && !editing && <div className="text-[11px] text-(--text-dim)">{t('variables.percharacter.empty')}</div>}
      {!editing && withOverride.map((h) => (
        <div key={h} className="flex items-center gap-2 border border-(--border) rounded-lg px-2 py-1.5 bg-(--surface) text-xs">
          <span className="font-mono">@{h}</span>
          <Button size="sm" className="ml-auto" onClick={() => setEditing(h)}>{t('variables.percharacter.edit')}</Button>
          <Button size="sm" onClick={() => { void saveFor(h, null).then((e) => setErr(e)); }}>{t('variables.percharacter.clear')}</Button>
        </div>
      ))}
      {editing && (
        <div className="border border-(--border) rounded-[10px] p-3 space-y-2">
          <button className="text-(--accent) text-xs cursor-pointer" onClick={() => setEditing(null)}>
            <i className="ri-arrow-left-line" /> @{editing} · {t('variables.percharacter.back')}
          </button>
          <OverrideEditor
            key={editing}
            base={card}
            override={files?.[editing]?.overrides?.[varKey] ?? {}}
            hasOverride={!!files?.[editing]?.overrides?.[varKey]}
            onSave={(ov) => saveFor(editing, ov)}
            onClear={async () => { await saveFor(editing, null); setEditing(null); }}
          />
        </div>
      )}
      {pickOpen && (
        <AccountPicker
          exclude={withOverride}
          onPick={(h) => { setPickOpen(false); setEditing(h); }}
          onClose={() => setPickOpen(false)}
        />
      )}
    </div>
  );
}

function CardGroup({ label, items, curKey, onSelect, emptyHint, collapsed, onToggle }: {
  label: string;
  items: Array<{ key: string; displayName: string; card: VariableCard; source: VariableValueSource; hasWorldOverride: boolean; unwritten: number }>;
  curKey: string | null;
  onSelect: (k: string) => void;
  emptyHint?: string;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      <button
        onClick={onToggle}
        className="flex items-center gap-1 w-full px-3 pt-2 pb-1 text-[11px] text-(--text-dim) tracking-wide cursor-pointer hover:text-(--text)"
      >
        <i className={collapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} />
        {label} <span className="text-(--text-faint)">{items.length}</span>
      </button>
      {collapsed ? null : (<>
      {!items.length && emptyHint && <div className="px-3 pb-2 text-[11px] text-(--text-faint)">{emptyHint}</div>}
      {items.map((it) => {
        const on = it.key === curKey;
        const kindLabel = it.card.kind === 'enum' ? t('variables.kind.enum') : it.card.kind === 'derived' ? t('variables.kind.derived') : t('variables.kind.cumulative');
        return (
          <button
            key={it.key}
            onClick={() => onSelect(it.key)}
            className={`flex items-center gap-2 w-full px-3 py-1.5 text-left text-xs border-b border-(--border) cursor-pointer transition-colors ${on ? 'text-(--accent)' : 'hover:bg-(--surface)'}`}
            style={on ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
          >
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold flex items-center gap-1">
                {it.displayName}
                {it.hasWorldOverride && <span className="text-[10px] text-(--warn) border border-(--warn) rounded px-1">{t('variables.tag.overridden')}</span>}
              </div>
              <div className="text-(--text-faint) text-[11px] truncate font-mono">{it.key}</div>
            </div>
            <div className="flex flex-col items-end gap-0.5 shrink-0">
              <span className="text-[10px] text-(--text-faint)">{kindLabel} · {t(`variables.source.${it.source}`)}</span>
              {it.unwritten > 0 && <span className="text-[10px] text-(--warn)">{t(it.card.kind === 'enum' ? 'variables.bands.missing.enum' : 'variables.bands.missing.numeric', { n: it.unwritten })}</span>}
              {it.unwritten < 0 && <span className="text-[10px] text-(--warn)">{t('variables.bands.none')}</span>}
            </div>
          </button>
        );
      })}
      </>)}
    </div>
  );
}
