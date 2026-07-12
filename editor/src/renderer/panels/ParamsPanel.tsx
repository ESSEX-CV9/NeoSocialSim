import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { api } from './npc/ui.js';
import { infoOn } from '../state/info-store.js';
import { DefCard } from './bridge/DefCard.js';
import { NewParamModal } from './bridge/NewParamModal.js';
import { buildKnownRefs, type RefEntry } from './bridge/expr-utils.js';

/**
 * 参数定义面板（docs/editor-redesign.md §5/§7，落"搭世界"）：世界级配置——定义角色内心由哪些数字构成、
 * 怎么随时间变、大模型能不能动。内置参数 + 世界自定义参数统一列出；选一个看/改运作设置（DefCard）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；参数读写逻辑复用（DefCard/NewParamModal 随下行桥重建）。
 */

type RawEntry = Record<string, unknown>;

export function ParamsPanel(_props: PanelProps) {
  const { t } = useI18n();
  const [params, setParams] = useState<{ global: Record<string, RawEntry>; world: Record<string, RawEntry> } | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const r = await api('/api/params', 'GET');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setParams((await r.json()) as { global: Record<string, RawEntry>; world: Record<string, RawEntry> });
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const items = useMemo(() => {
    if (!params) return [];
    const keys = [...Object.keys(params.global), ...Object.keys(params.world).filter((k) => !(k in params.global))];
    return keys.map((k) => {
      const merged = { ...params.global[k], ...params.world[k] } as RawEntry;
      return {
        key: k,
        zh: typeof merged.displayName === 'string' ? merged.displayName : k,
        custom: !(k in params.global),
        kind: merged.kind === 'derived' ? 'derived' : 'cumulative',
      };
    });
  }, [params]);

  const knownRefs: RefEntry[] = useMemo(() => buildKnownRefs(items.map((x) => ({ zh: x.zh, key: x.key }))), [items]);

  if (!params) return <div className="p-3 text-xs text-(--text-dim)">{err ?? t('params.loading')}</div>;

  const cur = sel ? items.find((x) => x.key === sel) : items[0];
  const curKey = cur?.key ?? null;
  const merged = curKey ? ({ ...params.global[curKey], ...params.world[curKey] } as RawEntry) : null;

  const del = async (key: string): Promise<void> => {
    const r = await api(`/api/params/${encodeURIComponent(key)}`, 'DELETE');
    if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setErr(j.error ?? t('params.deleteFail', { status: r.status })); return; }
    if (sel === key) setSel(null);
    void reload();
  };

  return (
    <div className="flex h-full min-h-0 text-(--text)">
      {/* 左：参数列表 */}
      <div className="w-56 shrink-0 border-r border-(--border) bg-(--glass-2) backdrop-blur-md flex flex-col">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-(--border) text-xs">
          <i className="ri-sliders-line text-(--accent)" />
          <span className="font-semibold">{t('params.title')}</span>
          <span className="text-(--text-dim)">{items.length}</span>
          <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => setNewOpen(true)} {...infoOn(t('params.new.info'))}>
            {t('params.new')}
          </Button>
        </div>
        {err && <p className="px-3 py-1.5 text-(--crit) text-xs">{err}</p>}
        <div className="flex-1 overflow-y-auto">
          {items.map((it) => {
            const on = it.key === curKey;
            return (
              <button
                key={it.key}
                onClick={() => setSel(it.key)}
                className={`flex items-center gap-2 w-full px-3 py-1.5 text-left text-xs border-b border-(--border) cursor-pointer transition-colors ${
                  on ? 'text-(--accent)' : 'hover:bg-(--surface)'
                }`}
                style={on ? { background: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{it.zh}</div>
                  <div className="text-(--text-faint) text-[11px] truncate font-mono">{it.key}</div>
                </div>
                <span className="text-[10px] text-(--text-faint)">{it.kind === 'derived' ? t('params.kind.derived') : t('params.kind.cumulative')}</span>
                {it.custom && <span className="text-[10px] text-(--warn)" title={t('params.custom.title')}>{t('params.custom')}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* 右：选中参数的运作设置 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-3">
        {curKey && merged ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-base font-bold">{cur!.zh}</span>
              <span className="text-[11px] text-(--text-dim) font-mono">{curKey}</span>
              {cur!.custom && (
                <Button variant="danger" size="sm" icon="ri-delete-bin-line" className="ml-auto" onClick={() => void del(curKey)} title={t('params.delete.title')}>
                  {t('params.delete')}
                </Button>
              )}
            </div>
            <DefCard
              paramKey={curKey}
              merged={merged}
              isWorldEntry={curKey in params.world}
              isCustom={!!cur!.custom}
              knownRefs={knownRefs}
              onSaved={() => void reload()}
            />
            <p className="text-[11px] text-(--text-dim) leading-relaxed mt-1">
              {t('params.note.pre')}<b className="text-(--text)">{t('params.note.bold')}</b>{t('params.note.post')}
            </p>
          </div>
        ) : (
          <div className="text-(--text-dim) text-sm p-4">{t('params.empty')}</div>
        )}
      </div>

      {newOpen && (
        <NewParamModal
          onCreated={(key) => { setNewOpen(false); void reload().then(() => setSel(key)); }}
          onClose={() => setNewOpen(false)}
        />
      )}
    </div>
  );
}
