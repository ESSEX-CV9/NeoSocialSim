import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import { api } from './npc/ui.js';
import { infoOn } from '../state/info-store.js';
import { DefCard } from './bridge/DefCard.js';
import { NewParamModal } from './bridge/NewParamModal.js';
import { buildKnownRefs, type RefEntry } from './bridge/expr-utils.js';

/**
 * 参数定义面板（docs/editor-redesign.md §5/§7，落"搭世界"）：世界级配置——定义角色内心由哪些数字构成、
 * 怎么随时间变、大模型能不能动。从下行桥面板迁出为独立入口（下行桥只写各档说话材料）。
 * 内置参数（全局）+ 世界自定义参数统一列出；选一个看/改它的运作设置（DefCard），可新建、可删自定义参数。
 */

type RawEntry = Record<string, unknown>;

export function ParamsPanel(_props: PanelProps) {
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

  if (!params) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载参数…'}</div>;

  const cur = sel ? items.find((x) => x.key === sel) : items[0];
  const curKey = cur?.key ?? null;
  const merged = curKey ? ({ ...params.global[curKey], ...params.world[curKey] } as RawEntry) : null;

  const del = async (key: string): Promise<void> => {
    const r = await api(`/api/params/${encodeURIComponent(key)}`, 'DELETE');
    if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setErr(j.error ?? `删除失败 ${r.status}`); return; }
    if (sel === key) setSel(null);
    void reload();
  };

  return (
    <div className="flex h-full min-h-0 text-(--text)">
      {/* 左：参数列表 */}
      <div className="w-56 shrink-0 border-r border-(--border) bg-(--panel2) flex flex-col">
        <div className="flex items-center gap-1.5 px-3 py-2 border-b border-(--border) text-xs">
          <i className="ri-sliders-line text-(--blue)" />
          <span className="font-semibold">参数</span>
          <span className="text-(--dim)">{items.length}</span>
          <button
            onClick={() => setNewOpen(true)}
            {...infoOn('新建一个世界自定义参数：定角色内心多一个数字维度。')}
            className="ml-auto px-1.5 py-0.5 rounded border border-(--blue) text-(--blue) cursor-pointer hover:bg-[#15202b]"
          >
            <i className="ri-add-line" /> 新建
          </button>
        </div>
        {err && <p className="px-3 py-1.5 text-(--pink) text-xs">{err}</p>}
        <div className="flex-1 overflow-y-auto">
          {items.map((it) => (
            <button
              key={it.key}
              onClick={() => setSel(it.key)}
              className={`flex items-center gap-2 w-full px-3 py-1.5 text-left text-xs border-b border-[#15171b] cursor-pointer ${
                it.key === curKey ? 'bg-[#15202b] text-(--blue) shadow-[inset_3px_0_0_var(--blue)]' : 'hover:bg-[#1a1d22]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{it.zh}</div>
                <div className="text-(--dim) text-[11px] truncate font-mono">{it.key}</div>
              </div>
              <span className="text-[10px] text-(--dim)">{it.kind === 'derived' ? '派生' : '累积'}</span>
              {it.custom && <span className="text-[10px] text-(--amber)" title="世界自定义参数">自定义</span>}
            </button>
          ))}
        </div>
      </div>

      {/* 右：选中参数的运作设置 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-3">
        {curKey && merged ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-base font-bold">{cur!.zh}</span>
              <span className="text-[11px] text-(--dim) font-mono">{curKey}</span>
              {cur!.custom && (
                <button
                  onClick={() => void del(curKey)}
                  className="ml-auto px-1.5 py-0.5 rounded border border-(--pink) text-(--pink) cursor-pointer hover:bg-[#2a1820] text-xs"
                  title="删除这个自定义参数"
                >
                  <i className="ri-delete-bin-line" /> 删除
                </button>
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
            <p className="text-[11px] text-(--dim) leading-relaxed mt-1">
              这里定"参数是什么、怎么变、大模型能不能动"。各档到了什么值该<b className="text-(--text)">怎么说话</b>在「建角色 → 下行桥」写。
            </p>
          </div>
        ) : (
          <div className="text-(--dim) text-sm p-4">左侧选一个参数看它的运作设置，或点「新建」定义一个。</div>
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
