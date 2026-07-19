import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_USD_TO_CNY,
  LLM_ROLES,
  effectivePricing,
  estimateCostCny,
  type LlmConfigFile,
  type LlmPriceTable,
  type LlmProviderBudget,
} from '@socialsim/shared';
import type { LlmConfigApi } from './api.js';
import { makeT, type Locale, type Messages } from './i18n.js';

/**
 * LLM 用量面板（设计 docs/llm-layer/m5-llm-usage-budget.md §6.2）：今天花了多少钱、都花在哪。
 * 数据 = 账本 token 聚合（后端只读直连 llm-usage.db，模拟器没跑也能看）× 价格
 * （作者填的模型价 > 内置资费表；未定价只显示 token）。金额全是估算——量级判断用，不作对账。
 * 逐供应商进度条对预算（每日/总额），超限标红「已停用」。
 */

const M: Messages = {
  'zh-CN': {
    title: '用量',
    estimateNote: '金额为估算，量级判断用',
    worldFilterHint: '只看某个世界产生的用量（账本按世界归因）。',
    allWorlds: '全部世界',
    refresh: '刷新',
    backendUnreachable: '后端不可达：{err}',
    todaySpend: '今日花销（估算）',
    todayTokens: '今日 token',
    unpriced: '其中未定价',
    unpricedHint: '这部分没算进钱——去 LLM 配置给模型定价',
    providerBudget: '供应商预算',
    disabledOverBudget: '已停用（超预算）',
    todayLabel: '今日',
    cumulativeLabel: '累计',
    perDay: '每日 ¥',
    totalCap: '总额 ¥',
    unlimited: '不限',
    dailyHint: '这一家每天最多花多少（估算口径的元）；到线当天停用这家、过 0 点自动恢复。留空=不限。',
    totalHint: '这一家自累计起点以来最多花多少；到线停用，调大或重置累计即恢复。留空=不限。',
    resetHint: '把总额的累计起点重置到现在——相当于重新开一池额度。',
    resetCumulative: '重置累计',
    saving: '保存中…',
    save: '保存',
    last7Usage: '近 7 天使用量',
    usageInput: '输入',
    usageOutput: '输出',
    byModel7d: '按模型（近 7 天）',
    tokCalls: '{tok} · {calls} 次',
    unpricedTag: '未定价',
    noRecordsModel: '近 7 天没有调用记录。跑起带 LLM 的模拟后这里会出账。',
    byRole7d: '按环节（近 7 天）',
    containsUnpriced: '含未定价',
    noRecords: '近 7 天没有调用记录。',
  },
  en: {
    title: 'Usage',
    estimateNote: 'Amounts are estimates, for order-of-magnitude judgment',
    worldFilterHint: 'Show only usage from a specific world (the ledger attributes by world).',
    allWorlds: 'All worlds',
    refresh: 'Refresh',
    backendUnreachable: 'Backend unreachable: {err}',
    todaySpend: "Today's spend (est.)",
    todayTokens: "Today's tokens",
    unpriced: 'Of which unpriced',
    unpricedHint: 'Not counted toward cost — set model pricing in LLM config',
    providerBudget: 'Provider budgets',
    disabledOverBudget: 'Disabled (over budget)',
    todayLabel: 'Today',
    cumulativeLabel: 'Total',
    perDay: 'Daily ¥',
    totalCap: 'Cap ¥',
    unlimited: 'No limit',
    dailyHint: 'Max this provider may spend per day (in CNY, estimated); on hitting the line it is disabled for the day and auto-restored after midnight. Empty = no limit.',
    totalHint: 'Max this provider may spend since the accumulation start; on hitting the line it is disabled — raise it or reset the total to restore. Empty = no limit.',
    resetHint: 'Reset the total accumulation start to now — like opening a fresh budget pool.',
    resetCumulative: 'Reset total',
    saving: 'Saving…',
    save: 'Save',
    last7Usage: 'Last 7 days usage',
    usageInput: 'Input',
    usageOutput: 'Output',
    byModel7d: 'By model (last 7 days)',
    tokCalls: '{tok} · {calls} calls',
    unpricedTag: 'Unpriced',
    noRecordsModel: 'No calls in the last 7 days. Run a simulation with LLM and it will show up here.',
    byRole7d: 'By stage (last 7 days)',
    containsUnpriced: 'Incl. unpriced',
    noRecords: 'No calls in the last 7 days.',
  },
};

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

/** getUsage(days, world) 的返回形态（源码消费的字段；接口签名为 unknown，取回后断言）。 */
interface UsageResponse {
  rows?: AggRow[];
  worlds?: string[];
}

/** getUsageSince(providerId, sinceMs) 的返回形态（只用到按模型聚合的 token）。 */
interface UsageSinceResponse {
  byModel?: Array<{ model: string; inputTokens: number; outputTokens: number }>;
}

const fmtY = (n: number): string => (n >= 100 ? `¥${Math.round(n)}` : `¥${n.toFixed(2)}`);
const fmtTok = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const todayStr = (): string => {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function UsagePanel({ api, activeWorld, locale }: { api: LlmConfigApi; activeWorld: { id: string; name: string } | null; locale: Locale }) {
  const t = makeT(M, locale);
  const [rows, setRows] = useState<AggRow[]>([]);
  const [worlds, setWorlds] = useState<string[]>([]);
  const [worldFilter, setWorldFilter] = useState(activeWorld?.id ?? '');
  // 世界筛选默认跟随活动世界：仅当活动世界真的切换时同步（不覆盖用户在同一世界内的手动选择）。
  useEffect(() => {
    setWorldFilter(activeWorld?.id ?? '');
  }, [activeWorld?.id]);
  const [cfg, setCfg] = useState<LlmConfigFile | null>(null);
  const [table, setTable] = useState<LlmPriceTable | null>(null);
  const [sinceTotals, setSinceTotals] = useState<Record<string, number | null>>({}); // providerId → 累计花销（¥）
  const [budgetToday, setBudgetToday] = useState<Record<string, number>>({}); // providerId → 今日花销（¥，跨世界全局，供预算判定用）
  const [err, setErr] = useState<string | null>(null);
  // 快捷设预算：每家的编辑草稿（只存改动；空串=不限），保存写回 llm-config（服务端保留掩码 key）。
  const [budgetDrafts, setBudgetDrafts] = useState<Record<string, { daily?: string; total?: string }>>({});
  const [savingBudget, setSavingBudget] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [u, c, tbl] = await Promise.all([
        api.getUsage(7, worldFilter || undefined),
        api.getConfig(),
        api.getPrices(),
      ]);
      const usage = u as UsageResponse;
      setRows(usage.rows ?? []);
      setWorlds(usage.worlds ?? []);
      const config = c;
      setCfg(config);
      setTable(tbl.entries?.length ? tbl : null);
      setErr(null);
      // 每日预算判定：花销口径必须与「总额」一致地取跨世界全局值（预算是每供应商全局上限，
      // 不能被世界筛选压低）。worldFilter 只作用于下方明细展示。世界为空=当前 rows 已是全局，直接复用。
      const priceTable = tbl.entries?.length ? tbl : null;
      const budgetRate = config.usdToCny ?? DEFAULT_USD_TO_CNY;
      const globalRows = worldFilter ? ((await api.getUsage(7)) as UsageResponse).rows ?? [] : (usage.rows ?? []);
      const dayNow = todayStr();
      const byProv: Record<string, number> = {};
      for (const r of globalRows) {
        if (r.day !== dayNow) continue;
        const provider = config.providers.find((p) => p.id === r.providerId);
        const pricing = effectivePricing(provider?.models.find((m) => m.id === r.model), r.model, priceTable);
        const c = estimateCostCny(r, pricing, budgetRate);
        if (c !== null) byProv[r.providerId] = (byProv[r.providerId] ?? 0) + c;
      }
      setBudgetToday(byProv);
      // 各家总额进度（只查设了总额上限的）。
      const totals: Record<string, number | null> = {};
      await Promise.all(
        (config.providers ?? []).filter((p) => p.budget?.totalCost !== undefined).map(async (p) => {
          try {
            const r = (await api.getUsageSince(p.id, p.budget?.sinceMs ?? 0)) as UsageSinceResponse;
            totals[p.id] = sumCost(p.id, r.byModel ?? [], config, tbl);
          } catch {
            totals[p.id] = null;
          }
        }),
      );
      setSinceTotals(totals);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [api, worldFilter]);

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
    for (const tok of byModel) {
      const pricing = effectivePricing(provider?.models.find((m) => m.id === tok.model), tok.model, priceTable);
      const c = estimateCostCny(tok, pricing, rate);
      if (c !== null) sum += c;
    }
    return sum;
  }

  /** 快捷保存某家预算（就地改，免跳 LLM 配置面板）；sinceReset=true 顺带把累计起点重置到现在。 */
  const saveBudget = async (providerId: string, sinceReset = false): Promise<void> => {
    if (!cfg) return;
    const p = cfg.providers.find((x) => x.id === providerId);
    if (!p) return;
    const d = budgetDrafts[providerId] ?? {};
    const dailyRaw = d.daily ?? (p.budget?.dailyCost != null ? String(p.budget.dailyCost) : '');
    const totalRaw = d.total ?? (p.budget?.totalCost != null ? String(p.budget.totalCost) : '');
    const b: LlmProviderBudget = {};
    const dn = Number(dailyRaw.trim());
    if (dailyRaw.trim() && Number.isFinite(dn) && dn > 0) b.dailyCost = dn;
    const tn = Number(totalRaw.trim());
    if (totalRaw.trim() && Number.isFinite(tn) && tn > 0) b.totalCost = tn;
    if (sinceReset) b.sinceMs = Date.now();
    else if (p.budget?.sinceMs !== undefined) b.sinceMs = p.budget.sinceMs;
    const budget = b.dailyCost !== undefined || b.totalCost !== undefined ? b : undefined;
    setSavingBudget(providerId);
    try {
      // 只改 providers（服务端逐字段合并、掩码 key 自动还原），不碰档位/环节等其它配置。
      const providers = cfg.providers.map((x) => {
        if (x.id !== providerId) return x;
        const next = { ...x };
        if (budget) next.budget = budget;
        else delete next.budget;
        return next;
      });
      await api.saveConfig({ ...cfg, providers });
      setBudgetDrafts((x) => {
        const n = { ...x };
        delete n[providerId];
        return n;
      });
      setErr(null);
      await reload();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSavingBudget(null);
    }
  };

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
    for (const r of todayRows) {
      todayTok += r.inputTokens + r.outputTokens;
      const c = costOf(r);
      if (c === null) unpricedTok += r.inputTokens + r.outputTokens;
      else todayCny += c;
    }
    // 近 7 天柱：day → 输入/输出 token（按用量而非钱）。
    const byDay = new Map<string, { input: number; output: number }>();
    for (const r of rows) {
      const e = byDay.get(r.day) ?? { input: 0, output: 0 };
      e.input += r.inputTokens;
      e.output += r.outputTokens;
      byDay.set(r.day, e);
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
      ro.cny = c === null ? null : ro.cny === null ? null : ro.cny + c;
      byRole.set(r.role, ro);
    }
    return { todayCny, todayTok, unpricedTok, byDay, byModel, byRole };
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
  const maxDay = Math.max(1, ...days.map((d) => {
    const e = agg.byDay.get(d);
    return e ? e.input + e.output : 0;
  }));

  const select = 'bg-(--card) border border-(--border) rounded px-1.5 py-0.5 text-xs outline-none cursor-pointer';

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-coins-line text-(--accent)" />
        <span className="font-semibold whitespace-nowrap">{t('title')}</span>
        <span className="text-(--text-dim) whitespace-nowrap">{t('estimateNote')}</span>
        <select value={worldFilter} onChange={(e) => setWorldFilter(e.target.value)} className={select} title={t('worldFilterHint')}>
          <option value="">{t('allWorlds')}</option>
          {worlds.map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
        <button onClick={() => void reload()} className="ml-auto px-1.5 py-0.5 rounded border border-(--border) bg-(--card) cursor-pointer hover:bg-[#2a2e33]">
          <i className="ri-refresh-line" /> {t('refresh')}
        </button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--accent-2) text-xs">{t('backendUnreachable', { err })}</p>}

      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-4 text-xs">
        {/* 今日概览 */}
        <section className="grid grid-cols-2 min-[480px]:grid-cols-3 gap-2">
          <div className="border border-(--border) rounded-md bg-(--card) px-3 py-2">
            <div className="text-[11px] text-(--text-dim)">{t('todaySpend')}</div>
            <div className="text-lg font-semibold tabular-nums">{fmtY(agg.todayCny)}</div>
          </div>
          <div className="border border-(--border) rounded-md bg-(--card) px-3 py-2">
            <div className="text-[11px] text-(--text-dim)">{t('todayTokens')}</div>
            <div className="text-lg font-semibold tabular-nums">{fmtTok(agg.todayTok)}</div>
          </div>
          <div className="border border-(--border) rounded-md bg-(--card) px-3 py-2">
            <div className="text-[11px] text-(--text-dim)">{t('unpriced')}</div>
            <div className={`text-lg font-semibold tabular-nums ${agg.unpricedTok > 0 ? 'text-(--accent-2)' : ''}`}>{fmtTok(agg.unpricedTok)}</div>
            {agg.unpricedTok > 0 && <div className="text-[10px] text-(--accent-2)">{t('unpricedHint')}</div>}
          </div>
        </section>

        {/* 逐供应商预算进度 */}
        {cfg && cfg.providers.length > 0 && (
          <section>
            <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('providerBudget')}</h3>
            <div className="flex flex-col gap-1.5">
              {cfg.providers.map((p) => {
                const spent = budgetToday[p.id] ?? 0;
                const daily = p.budget?.dailyCost;
                const total = p.budget?.totalCost;
                const since = sinceTotals[p.id];
                const overDaily = daily !== undefined && spent >= daily;
                const overTotal = total !== undefined && since != null && since >= total;
                const over = overDaily || overTotal;
                const draft = budgetDrafts[p.id];
                const dailyDraft = draft?.daily ?? (daily != null ? String(daily) : '');
                const totalDraft = draft?.total ?? (total != null ? String(total) : '');
                const dirty = draft !== undefined;
                const saving = savingBudget === p.id;
                const setDraft = (patch: { daily?: string; total?: string }): void =>
                  setBudgetDrafts((x) => ({ ...x, [p.id]: { daily: dailyDraft, total: totalDraft, ...(x[p.id] ?? {}), ...patch } }));
                const miniInput = 'w-16 bg-(--card) border border-(--border) rounded px-1.5 py-0.5 text-[11px] tabular-nums outline-none focus:border-(--accent)';
                return (
                  <div key={p.id} className="border border-(--border) rounded-md bg-(--card) px-2.5 py-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold whitespace-nowrap">{p.name || p.id}</span>
                      {over && <span className="text-[10px] px-1.5 py-0.5 rounded bg-(--accent-2) text-white font-semibold whitespace-nowrap">{t('disabledOverBudget')}</span>}
                      <span className="ml-auto tabular-nums text-(--text-dim)">
                        {t('todayLabel')} {fmtY(spent)}{daily !== undefined ? ` / ${fmtY(daily)}` : ''}
                        {total !== undefined && since != null ? ` · ${t('cumulativeLabel')} ${fmtY(since)} / ${fmtY(total)}` : ''}
                      </span>
                    </div>
                    {daily !== undefined && (
                      <div className="mt-1 h-1.5 rounded bg-(--card) overflow-hidden">
                        <div
                          className="h-full rounded"
                          style={{ width: `${Math.min(100, (spent / daily) * 100)}%`, background: overDaily ? 'var(--accent-2)' : spent >= daily * 0.8 ? 'var(--warn)' : 'var(--good)' }}
                        />
                      </div>
                    )}
                    {/* 快捷设预算：就地改这一家的上限，免跳 LLM 配置面板；保存即热载生效。 */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-(--text-dim)">
                      <span className="whitespace-nowrap">{t('perDay')}</span>
                      <input className={miniInput} value={dailyDraft} placeholder={t('unlimited')} onChange={(e) => setDraft({ daily: e.target.value })} title={t('dailyHint')} />
                      <span className="whitespace-nowrap">{t('totalCap')}</span>
                      <input className={miniInput} value={totalDraft} placeholder={t('unlimited')} onChange={(e) => setDraft({ total: e.target.value })} title={t('totalHint')} />
                      {total !== undefined && (
                        <button
                          className="px-1.5 py-0.5 rounded border border-(--border) cursor-pointer hover:text-(--text) whitespace-nowrap disabled:opacity-40"
                          disabled={saving}
                          title={t('resetHint')}
                          onClick={() => void saveBudget(p.id, true)}
                        >
                          {t('resetCumulative')}
                        </button>
                      )}
                      <button
                        className={`px-2 py-0.5 rounded border whitespace-nowrap disabled:opacity-40 ${dirty ? 'border-(--accent) text-(--accent) cursor-pointer hover:bg-[#15202b]' : 'border-(--border) cursor-default'}`}
                        disabled={!dirty || saving}
                        onClick={() => void saveBudget(p.id)}
                      >
                        {saving ? t('saving') : t('save')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 近 7 天使用量：每柱按输入/输出 token 堆叠 */}
        <section>
          <div className="flex items-center gap-3 mb-1.5">
            <h3 className="text-(--text-dim) font-semibold">{t('last7Usage')}</h3>
            <span className="flex items-center gap-1 text-[10px] text-(--text-dim)"><span className="w-2 h-2 rounded-sm" style={{ background: '#3a4a5c' }} />{t('usageInput')}</span>
            <span className="flex items-center gap-1 text-[10px] text-(--text-dim)"><span className="w-2 h-2 rounded-sm" style={{ background: 'var(--accent)' }} />{t('usageOutput')}</span>
          </div>
          <div className="flex items-end gap-1.5 h-24 border border-(--border) rounded-md bg-(--card) px-3 pt-2 pb-1">
            {days.map((d) => {
              const e = agg.byDay.get(d) ?? { input: 0, output: 0 };
              const total = e.input + e.output;
              const h = Math.max(total > 0 ? 3 : 1, (total / maxDay) * 56);
              const outH = total > 0 ? (e.output / total) * h : 0;
              const inH = total > 0 ? h - outH : 0;
              return (
                <div key={d} className="flex-1 flex flex-col items-center justify-end gap-0.5 min-w-0" title={`${d} · ${t('usageInput')} ${fmtTok(e.input)} / ${t('usageOutput')} ${fmtTok(e.output)}`}>
                  <span className="text-[9px] text-(--text-dim) tabular-nums">{total > 0 ? fmtTok(total) : ''}</span>
                  <div className="w-full rounded-t overflow-hidden flex flex-col justify-end" style={{ height: `${h}px` }}>
                    <div className="w-full shrink-0" style={{ height: `${outH}px`, background: 'var(--accent)' }} />
                    <div className="w-full shrink-0" style={{ height: `${inH}px`, background: '#3a4a5c' }} />
                  </div>
                  <span className="text-[9px] text-(--text-dim)">{d.slice(5)}</span>
                </div>
              );
            })}
          </div>
        </section>

        {/* 明细 */}
        <section className="grid grid-cols-1 min-[720px]:grid-cols-2 gap-4">
          <div>
            <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('byModel7d')}</h3>
            <div className="border border-(--border) rounded-md overflow-hidden">
              {[...agg.byModel.entries()].sort((a, b) => (b[1].cny ?? 0) - (a[1].cny ?? 0)).map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{k}</span>
                  <span className="text-(--text-dim) tabular-nums">{t('tokCalls', { tok: fmtTok(v.tok), calls: v.calls })}</span>
                  <span className="w-16 text-right tabular-nums font-semibold">{v.cny === null ? <span className="text-(--accent-2)">{t('unpricedTag')}</span> : fmtY(v.cny)}</span>
                </div>
              ))}
              {agg.byModel.size === 0 && <p className="px-2.5 py-2 text-(--text-dim)">{t('noRecordsModel')}</p>}
            </div>
          </div>
          <div>
            <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('byRole7d')}</h3>
            <div className="border border-(--border) rounded-md overflow-hidden">
              {[...agg.byRole.entries()].sort((a, b) => (b[1].cny ?? 0) - (a[1].cny ?? 0)).map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                  <span className="min-w-0 flex-1 truncate">{roleName(k)}</span>
                  <span className="text-(--text-dim) tabular-nums">{t('tokCalls', { tok: fmtTok(v.tok), calls: v.calls })}</span>
                  <span className="w-16 text-right tabular-nums font-semibold">{v.cny === null ? <span className="text-(--accent-2)">{t('containsUnpriced')}</span> : fmtY(v.cny)}</span>
                </div>
              ))}
              {agg.byRole.size === 0 && <p className="px-2.5 py-2 text-(--text-dim)">{t('noRecords')}</p>}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
