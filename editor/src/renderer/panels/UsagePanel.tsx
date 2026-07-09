import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import {
  DEFAULT_USD_TO_CNY,
  LLM_ROLES,
  effectivePricing,
  estimateCostCny,
  type LlmConfigFile,
  type LlmPriceTable,
} from '@socialsim/shared';
import { infoOn } from '../state/info-store.js';

/**
 * LLM 用量面板（设计 docs/llm-layer/m5-llm-usage-budget.md §6.2）：今天花了多少钱、都花在哪。
 * 数据 = 账本 token 聚合（编辑器后端只读直连 llm-usage.db，模拟器没跑也能看）× 价格
 * （作者填的模型价 > 内置资费表；未定价只显示 token）。金额全是估算——量级判断用，不作对账。
 * 逐供应商进度条对预算（每日/总额），超限标红「已停用」。
 */

interface AggRow {
  day: string;
  providerId: string;
  model: string;
  role: string;
  worldId: string | null;
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

const fmtY = (n: number): string => (n >= 100 ? `¥${Math.round(n)}` : `¥${n.toFixed(2)}`);
const fmtTok = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const todayStr = (): string => {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function UsagePanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [rows, setRows] = useState<AggRow[]>([]);
  const [worlds, setWorlds] = useState<string[]>([]);
  const [worldFilter, setWorldFilter] = useState('');
  const [cfg, setCfg] = useState<LlmConfigFile | null>(null);
  const [table, setTable] = useState<LlmPriceTable | null>(null);
  const [sinceTotals, setSinceTotals] = useState<Record<string, number | null>>({}); // providerId → 累计花销（¥）
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [u, c, t] = await Promise.all([
        fetch(`${backend}/api/llm-usage?days=7${worldFilter ? `&world=${encodeURIComponent(worldFilter)}` : ''}`).then((r) => r.json()),
        fetch(`${backend}/api/llm-config`).then((r) => r.json()),
        fetch(`${backend}/api/llm-prices`).then((r) => r.json()),
      ]);
      setRows(((u as { rows?: AggRow[] }).rows ?? []));
      setWorlds((u as { worlds?: string[] }).worlds ?? []);
      const config = c as LlmConfigFile;
      setCfg(config);
      setTable((t as LlmPriceTable)?.entries?.length ? (t as LlmPriceTable) : null);
      setErr(null);
      // 各家总额进度（只查设了总额上限的）。
      const totals: Record<string, number | null> = {};
      await Promise.all(
        (config.providers ?? []).filter((p) => p.budget?.totalCost !== undefined).map(async (p) => {
          try {
            const r = (await fetch(`${backend}/api/llm-usage/since?providerId=${encodeURIComponent(p.id)}&sinceMs=${p.budget?.sinceMs ?? 0}`).then((x) => x.json())) as {
              byModel?: Array<{ model: string; inputTokens: number; outputTokens: number }>;
            };
            totals[p.id] = sumCost(p.id, r.byModel ?? [], config, (t as LlmPriceTable) ?? null);
          } catch {
            totals[p.id] = null;
          }
        }),
      );
      setSinceTotals(totals);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend, worldFilter]);

  useEffect(() => {
    void reload();
    const id = setInterval(() => void reload(), 15_000);
    return () => clearInterval(id);
  }, [reload]);

  /** 一组按模型聚合的 token 折算成元（与模拟器同一套共享口径）；未定价模型跳过。 */
  function sumCost(providerId: string, byModel: Array<{ model: string; inputTokens: number; outputTokens: number }>, config: LlmConfigFile, priceTable: LlmPriceTable | null): number {
    const provider = config.providers.find((p) => p.id === providerId);
    const rate = config.usdToCny ?? DEFAULT_USD_TO_CNY;
    let sum = 0;
    for (const t of byModel) {
      const pricing = effectivePricing(provider?.models.find((m) => m.id === t.model), t.model, priceTable);
      const c = estimateCostCny(t, pricing, rate);
      if (c !== null) sum += c;
    }
    return sum;
  }

  const rate = cfg?.usdToCny ?? DEFAULT_USD_TO_CNY;
  /** 单行的钱（未定价 null）。 */
  const costOf = useCallback(
    (r: AggRow): number | null => {
      const provider = cfg?.providers.find((p) => p.id === r.providerId);
      const pricing = effectivePricing(provider?.models.find((m) => m.id === r.model), r.model, table);
      return estimateCostCny(r, pricing, rate);
    },
    [cfg, table, rate],
  );

  const today = todayStr();
  const agg = useMemo(() => {
    const todayRows = rows.filter((r) => r.day === today);
    let todayCny = 0;
    let todayTok = 0;
    let unpricedTok = 0;
    const byProviderToday = new Map<string, number>();
    for (const r of todayRows) {
      todayTok += r.inputTokens + r.outputTokens;
      const c = costOf(r);
      if (c === null) unpricedTok += r.inputTokens + r.outputTokens;
      else {
        todayCny += c;
        byProviderToday.set(r.providerId, (byProviderToday.get(r.providerId) ?? 0) + c);
      }
    }
    // 近 7 天柱：day → 钱。
    const byDay = new Map<string, number>();
    for (const r of rows) {
      const c = costOf(r);
      if (c !== null) byDay.set(r.day, (byDay.get(r.day) ?? 0) + c);
    }
    // 明细：按模型 / 按环节。
    const byModel = new Map<string, { cny: number | null; tok: number; calls: number }>();
    const byRole = new Map<string, { cny: number | null; tok: number; calls: number }>();
    for (const r of rows) {
      const c = costOf(r);
      const mk = `${r.providerId}/${r.model}`;
      const m = byModel.get(mk) ?? { cny: 0, tok: 0, calls: 0 };
      m.tok += r.inputTokens + r.outputTokens;
      m.calls += r.calls;
      m.cny = c === null ? null : m.cny === null ? null : m.cny + c;
      byModel.set(mk, m);
      const ro = byRole.get(r.role) ?? { cny: 0, tok: 0, calls: 0 };
      ro.tok += r.inputTokens + r.outputTokens;
      ro.calls += r.calls;
      if (c !== null && ro.cny !== null) ro.cny += c;
      byRole.set(r.role, ro);
    }
    return { todayCny, todayTok, unpricedTok, byProviderToday, byDay, byModel, byRole };
  }, [rows, costOf, today]);

  const roleName = (id: string): string => LLM_ROLES.find((r) => r.id === id)?.name ?? id;
  const days = useMemo(() => {
    const out: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const p = (n: number): string => String(n).padStart(2, '0');
      out.push(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
    }
    return out;
  }, []);
  const maxDay = Math.max(0.001, ...days.map((d) => agg.byDay.get(d) ?? 0));

  const select = 'bg-(--chip) border border-(--border) rounded px-1.5 py-0.5 text-xs outline-none cursor-pointer';

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-coins-line text-(--blue)" />
        <span className="font-semibold">用量</span>
        <span className="text-(--dim)">金额为估算（模型价 × token），量级判断用</span>
        <select value={worldFilter} onChange={(e) => setWorldFilter(e.target.value)} className={select} {...infoOn('只看某个世界产生的用量（账本按世界归因）。')}>
          <option value="">全部世界</option>
          {worlds.map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
        <button onClick={() => void reload()} className="ml-auto px-1.5 py-0.5 rounded border border-(--border) bg-(--chip) cursor-pointer hover:bg-[#2a2e33]">
          <i className="ri-refresh-line" /> 刷新
        </button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--pink) text-xs">编辑器后端不可达：{err}</p>}

      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-4 text-xs">
        {/* 今日概览 */}
        <section className="grid grid-cols-2 min-[480px]:grid-cols-3 gap-2">
          <div className="border border-(--border) rounded-md bg-(--panel2) px-3 py-2">
            <div className="text-[11px] text-(--dim)">今日花销（估算）</div>
            <div className="text-lg font-semibold tabular-nums">{fmtY(agg.todayCny)}</div>
          </div>
          <div className="border border-(--border) rounded-md bg-(--panel2) px-3 py-2">
            <div className="text-[11px] text-(--dim)">今日 token</div>
            <div className="text-lg font-semibold tabular-nums">{fmtTok(agg.todayTok)}</div>
          </div>
          <div className="border border-(--border) rounded-md bg-(--panel2) px-3 py-2">
            <div className="text-[11px] text-(--dim)">其中未定价</div>
            <div className={`text-lg font-semibold tabular-nums ${agg.unpricedTok > 0 ? 'text-(--pink)' : ''}`}>{fmtTok(agg.unpricedTok)}</div>
            {agg.unpricedTok > 0 && <div className="text-[10px] text-(--pink)">这部分没算进钱——去 LLM 配置给模型定价</div>}
          </div>
        </section>

        {/* 逐供应商预算进度 */}
        {cfg && cfg.providers.length > 0 && (
          <section>
            <h3 className="text-(--dim) font-semibold mb-1.5">供应商预算</h3>
            <div className="flex flex-col gap-1.5">
              {cfg.providers.map((p) => {
                const spent = agg.byProviderToday.get(p.id) ?? 0;
                const daily = p.budget?.dailyCost;
                const total = p.budget?.totalCost;
                const since = sinceTotals[p.id];
                const overDaily = daily !== undefined && spent >= daily;
                const overTotal = total !== undefined && since != null && since >= total;
                const over = overDaily || overTotal;
                return (
                  <div key={p.id} className="border border-(--border) rounded-md bg-(--panel2) px-2.5 py-1.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{p.name || p.id}</span>
                      {over && <span className="text-[10px] px-1.5 py-0.5 rounded bg-(--pink) text-white font-semibold">已停用（超预算）</span>}
                      <span className="ml-auto tabular-nums text-(--dim)">
                        今日 {fmtY(spent)}{daily !== undefined ? ` / ${fmtY(daily)}` : ''}
                        {total !== undefined && since != null ? ` · 累计 ${fmtY(since)} / ${fmtY(total)}` : ''}
                        {!p.budget ? ' · 未设预算' : ''}
                      </span>
                    </div>
                    {daily !== undefined && (
                      <div className="mt-1 h-1.5 rounded bg-(--chip) overflow-hidden">
                        <div
                          className="h-full rounded"
                          style={{ width: `${Math.min(100, (spent / daily) * 100)}%`, background: overDaily ? 'var(--pink)' : spent >= daily * 0.8 ? 'var(--amber)' : 'var(--green)' }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 近 7 天 */}
        <section>
          <h3 className="text-(--dim) font-semibold mb-1.5">近 7 天花销</h3>
          <div className="flex items-end gap-1.5 h-24 border border-(--border) rounded-md bg-(--panel2) px-3 pt-2 pb-1">
            {days.map((d) => {
              const v = agg.byDay.get(d) ?? 0;
              return (
                <div key={d} className="flex-1 flex flex-col items-center justify-end gap-0.5 min-w-0" title={`${d} · ${fmtY(v)}`}>
                  <span className="text-[9px] text-(--dim) tabular-nums">{v > 0 ? fmtY(v) : ''}</span>
                  <div className="w-full rounded-t" style={{ height: `${Math.max(v > 0 ? 3 : 1, (v / maxDay) * 56)}px`, background: d === today ? 'var(--blue)' : '#3a4a5c' }} />
                  <span className="text-[9px] text-(--dim)">{d.slice(5)}</span>
                </div>
              );
            })}
          </div>
        </section>

        {/* 明细 */}
        <section className="grid grid-cols-1 min-[720px]:grid-cols-2 gap-4">
          <div>
            <h3 className="text-(--dim) font-semibold mb-1.5">按模型（近 7 天）</h3>
            <div className="border border-(--border) rounded-md overflow-hidden">
              {[...agg.byModel.entries()].sort((a, b) => (b[1].cny ?? 0) - (a[1].cny ?? 0)).map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{k}</span>
                  <span className="text-(--dim) tabular-nums">{fmtTok(v.tok)} · {v.calls} 次</span>
                  <span className="w-16 text-right tabular-nums font-semibold">{v.cny === null ? <span className="text-(--pink)">未定价</span> : fmtY(v.cny)}</span>
                </div>
              ))}
              {agg.byModel.size === 0 && <p className="px-2.5 py-2 text-(--dim)">近 7 天没有调用记录。跑起带 LLM 的模拟后这里会出账。</p>}
            </div>
          </div>
          <div>
            <h3 className="text-(--dim) font-semibold mb-1.5">按环节（近 7 天）</h3>
            <div className="border border-(--border) rounded-md overflow-hidden">
              {[...agg.byRole.entries()].sort((a, b) => (b[1].cny ?? 0) - (a[1].cny ?? 0)).map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                  <span className="min-w-0 flex-1 truncate">{roleName(k)}</span>
                  <span className="text-(--dim) tabular-nums">{fmtTok(v.tok)} · {v.calls} 次</span>
                  <span className="w-16 text-right tabular-nums font-semibold">{v.cny === null ? <span className="text-(--pink)">含未定价</span> : fmtY(v.cny)}</span>
                </div>
              ))}
              {agg.byRole.size === 0 && <p className="px-2.5 py-2 text-(--dim)">近 7 天没有调用记录。</p>}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
