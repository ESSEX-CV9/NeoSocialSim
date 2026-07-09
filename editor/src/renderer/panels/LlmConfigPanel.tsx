import { useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import {
  DEFAULT_USD_TO_CNY,
  LLM_ROLES,
  lookupPriceTable,
  type LlmCallParams,
  type LlmConfigFile,
  type LlmDialect,
  type LlmModelEntry,
  type LlmPriceTable,
  type LlmPricing,
  type LlmProviderBudget,
  type LlmProviderEntry,
  type LlmReasoningEffort,
  type LlmRoleId,
  type LlmWorldPolicy,
} from '@socialsim/shared';
import { useActiveWorld } from '../hooks/useActiveWorld.js';
import { btn, btnPrimary, Checkbox, input } from '../ui.js';

/**
 * LLM 接入配置面板（设计 docs/llm-layer/m5-editor-design.md §8）：
 * 三张卡：供应商与模型（全局共享的装机资产，data/llm-config.json，经编辑器后端代理 admin，key 掩码回显）、
 * 策略（档位/调用环节）、看图能力（视觉补齐/看图模型/直接看图）。后两张卡各自左上角切换作用域——
 * 「全局设定」（llm-config.json）/「本世界」（data/worlds/<id>/llm-policy.json，编辑器后端直读写，
 * 逐项覆盖、未覆盖跟随全局设定）。全局与本世界各自保存；模拟器监听两份文件，保存即热载。
 * 「看图用的模型」下拉常驻显示、只列勾了「能看图」的模型（= 调用环节「图片描述」行，双向同步）。
 */

type Provider = LlmProviderEntry;
type LlmConfig = LlmConfigFile;

const DIALECTS: Array<{ value: LlmDialect; label: string }> = [
  { value: 'openai', label: 'OpenAI 兼容协议' },
  { value: 'openai-responses', label: 'OpenAI Responses 协议' },
  { value: 'anthropic', label: 'Anthropic 协议' },
  { value: 'google', label: 'Google 协议' },
];

const EFFORTS: LlmReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

const MEDIA_SWITCHES: Array<{ key: 'captionEnabled' | 'directVision'; label: string; desc: string }> = [
  {
    key: 'captionEnabled',
    label: '选图前生成图片描述',
    desc: '——由下面选定的看图模型给候选图生成文字说明，供不能看图的模型选图时参考',
  },
  {
    key: 'directVision',
    label: '内容生成模型直接看图',
    desc: '——内容生成环节所用模型勾了「能看图」时，候选图直接以图片发给它，由它亲自看图选图',
  },
];

const base = (): string => window.editor.backendUrl;
const newId = (): string => (globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2, 10)}`);

const lbl = 'text-[11px] text-(--dim)';

/** 参数集编辑（供应商默认与模型覆盖同一套控件）：每项 = 启用开关 + 值。 */
function ParamsEditor({ value, onChange }: { value: LlmCallParams | undefined; onChange: (p: LlmCallParams | undefined) => void }) {
  const p = value ?? {};
  const set = (patch: Partial<LlmCallParams>, removeKey?: keyof LlmCallParams) => {
    const next: LlmCallParams = { ...p, ...patch };
    if (removeKey) delete next[removeKey];
    onChange(Object.keys(next).length ? next : undefined);
  };
  const row = (
    key: keyof LlmCallParams,
    label: string,
    control: React.ReactNode,
    defaultVal: LlmCallParams[keyof LlmCallParams],
    hint?: string,
  ) => {
    const enabled = p[key] !== undefined;
    return (
      <div className="flex items-center gap-2" key={key}>
        <Checkbox
          className="w-32 shrink-0"
          checked={enabled}
          title={hint}
          onChange={(on) => (on ? set({ [key]: defaultVal } as Partial<LlmCallParams>) : set({}, key))}
        >
          <span className={lbl}>{label}</span>
        </Checkbox>
        {enabled ? control : <span className="text-[11px] text-(--dim) opacity-60">使用服务方默认值</span>}
      </div>
    );
  };
  const num = (key: keyof LlmCallParams, step: number, min?: number, max?: number) => (
    <input
      className={`${input} w-28`}
      type="number"
      step={step}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      value={(p[key] as number) ?? ''}
      onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<LlmCallParams>)}
    />
  );
  return (
    <div className="space-y-1.5">
      {row('stream', '流式输出', <span className={lbl}>已开启：以流式接收，长回复更不容易被网关中断</span>, true, '流式接收后聚合，结果与非流式相同')}
      {row('timeoutMs', '超时 (ms)', num('timeoutMs', 1000, 1000), 120000)}
      {row('maxRetries', '自动重试', num('maxRetries', 1, 0, 5), 2, '仅对限流、服务端故障与网络错误重试；不启用 = 不重试')}
      {row('temperature', '温度', num('temperature', 0.1, 0, 2), 1)}
      {row('topP', 'Top-P', num('topP', 0.05, 0, 1), 1)}
      {row('maxOutputTokens', '最大输出', num('maxOutputTokens', 256, 1), 4096, '输出上限的默认值；各调用环节自带的上限优先')}
      {row(
        'reasoningEffort',
        '思考强度',
        <select className={input} value={p.reasoningEffort ?? 'medium'} onChange={(e) => set({ reasoningEffort: e.target.value as LlmReasoningEffort })}>
          {EFFORTS.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>,
        'medium',
        '支持推理的模型才生效；none = 关闭思考',
      )}
      {row('strictTools', '严格工具模式', <span className={lbl}>已开启：要求 API 严格校验工具参数格式（Google 协议不支持，忽略）</span>, true)}
    </div>
  );
}

/** 拉取模型结果弹窗：服务方列表可能很长（Gemini 60+），逐个勾选要加入的；已在列表的标灰不可重复加入。 */
function ModelPickModal({ title, fetched, existing, onConfirm, onClose }: {
  title: string;
  fetched: string[];
  existing: Set<string>;
  onConfirm: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = fetched.filter((id) => !q || id.toLowerCase().includes(q.toLowerCase()));
  const selectable = list.filter((id) => !existing.has(id));
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-120 max-h-[80vh] bg-(--panel) border border-(--border) rounded-xl p-4 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{title}</div>
        <div className="flex items-center gap-2">
          <input className={`${input} flex-1`} autoFocus placeholder="搜索模型 id…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className={btn} onClick={() => setSel((s) => new Set([...s, ...selectable]))}>全选</button>
          <button className={btn} onClick={() => setSel(new Set())}>清空</button>
        </div>
        <div className="overflow-y-auto space-y-0.5 min-h-24">
          {list.map((id) =>
            existing.has(id) ? (
              <div key={id} className="flex items-center gap-2 px-2 py-1 text-xs font-mono text-(--dim) opacity-60">
                <i className="ri-check-line" /> {id}
                <span className="ml-auto text-[10px]">已在列表</span>
              </div>
            ) : (
              <Checkbox key={id} className="px-2 py-1" checked={sel.has(id)} onChange={() => toggle(id)}>
                <span className="text-xs font-mono">{id}</span>
              </Checkbox>
            ),
          )}
          {!list.length && <div className="text-(--dim) text-xs p-2">没有匹配的模型</div>}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-(--dim) mr-auto">共 {fetched.length} 个，已选 {sel.size} 个</span>
          <button className={btn} onClick={onClose}>取消</button>
          <button className={btnPrimary} disabled={sel.size === 0} onClick={() => onConfirm([...sel])}>加入所选</button>
        </div>
      </div>
    </div>
  );
}

/**
 * 自定义请求头编辑（走网关/中转时附带的额外请求头）。
 * 行列表是本地草稿：新加的空行留在界面上让用户填，往上提交时才过滤空键——
 * 若直接从 value 现算行，空键行会被过滤掉、「+ 加请求头」点了没反应。
 * 调用处用 key={provider.id} 保证切换供应商时重置草稿。
 */
function HeadersEditor({ value, onChange }: { value: Record<string, string> | undefined; onChange: (h: Record<string, string> | undefined) => void }) {
  const [rows, setRows] = useState<Array<[string, string]>>(() => Object.entries(value ?? {}));
  const apply = (list: Array<[string, string]>) => {
    setRows(list);
    const obj = Object.fromEntries(list.filter(([k]) => k.trim()));
    onChange(Object.keys(obj).length ? obj : undefined);
  };
  return (
    <div className="space-y-1">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input className={`${input} w-40`} value={k} placeholder="请求头名" onChange={(e) => apply(rows.map((kv, j) => (j === i ? [e.target.value, kv[1]] : kv)))} />
          <input className={`${input} flex-1`} value={v} placeholder="值" onChange={(e) => apply(rows.map((kv, j) => (j === i ? [kv[0], e.target.value] : kv)))} />
          <button className="text-(--pink) text-xs cursor-pointer" onClick={() => apply(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className={btn} onClick={() => apply([...rows, ['', '']])}>+ 加请求头</button>
    </div>
  );
}

export function LlmConfigPanel(_props: PanelProps) {
  const world = useActiveWorld();
  const [cfg, setCfg] = useState<LlmConfig | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [openModels, setOpenModels] = useState<Set<string>>(new Set());
  const [showDefaults, setShowDefaults] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** 拉取模型的弹窗态：拉到的列表待用户勾选加入。 */
  const [pickModels, setPickModels] = useState<{ providerId: string; fetched: string[] } | null>(null);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  // 作用域：全局设定（llm-config.json）/ 本世界覆盖（llm-policy.json）——策略卡与看图能力卡各自独立切换
  const [scope, setScope] = useState<'global' | 'world'>('global');
  const [visionScope, setVisionScope] = useState<'global' | 'world'>('global');
  const [policy, setPolicy] = useState<LlmWorldPolicy | null>(null);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyMsg, setPolicyMsg] = useState<string | null>(null);

  // 内置资费表（作者没填价时的缺省显示 + 一键采用）。
  const [priceTable, setPriceTable] = useState<LlmPriceTable | null>(null);

  useEffect(() => {
    void fetch(`${base()}/api/llm-config`)
      .then((r) => r.json())
      .then((c: Partial<LlmConfig>) => {
        const loaded: LlmConfig = {
          providers: c.providers ?? [], highModel: c.highModel ?? '', lowModel: c.lowModel ?? '',
          roles: c.roles ?? {}, media: c.media ?? {},
          ...(typeof c.usdToCny === 'number' ? { usdToCny: c.usdToCny } : {}),
        };
        setCfg(loaded);
        setSelectedId(loaded.providers[0]?.id ?? null);
      })
      .catch((e) => {
        setCfg({ providers: [], highModel: '', lowModel: '', roles: {}, media: {} });
        setNotice({ kind: 'error', text: `读取配置失败：${String(e)}` });
      });
    void fetch(`${base()}/api/llm-prices`)
      .then((r) => r.json())
      .then((t: LlmPriceTable) => setPriceTable(t?.entries?.length ? t : null))
      .catch(() => {});
  }, []);

  // 跟随活动世界加载该世界的策略覆盖
  useEffect(() => {
    if (!world.id) return;
    setPolicy(null);
    setPolicyDirty(false);
    setPolicyMsg(null);
    void fetch(`${base()}/api/llm-policy`)
      .then((r) => r.json())
      .then((p: LlmWorldPolicy) => setPolicy(p ?? {}))
      .catch(() => {
        setPolicy({});
        setPolicyMsg('读取世界策略失败，按"全部跟随全局"显示');
      });
  }, [world.id]);

  const provider = useMemo(() => cfg?.providers.find((p) => p.id === selectedId) ?? null, [cfg, selectedId]);

  if (!cfg) return <div className="p-3 text-sm text-(--dim)">加载 LLM 配置…</div>;

  const mutate = (fn: (c: LlmConfig) => LlmConfig) => {
    setCfg((c) => (c ? fn(c) : c));
    setDirty(true);
  };
  /** 合并补丁：值为 undefined 的键做删除（撤销可选字段），其余覆盖。 */
  const cleanMerge = <T extends object>(obj: T, patch: { [K in keyof T]?: T[K] | undefined }): T => {
    const out = { ...obj, ...patch } as Record<string, unknown>;
    for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete out[k];
    return out as T;
  };
  const setProvider = (id: string, patch: { [K in keyof Provider]?: Provider[K] | undefined }) =>
    mutate((c) => ({ ...c, providers: c.providers.map((p) => (p.id === id ? cleanMerge(p, patch) : p)) }));
  const setModel = (pid: string, idx: number, patch: { [K in keyof LlmModelEntry]?: LlmModelEntry[K] | undefined }) =>
    mutate((c) => ({
      ...c,
      providers: c.providers.map((p) => (p.id === pid ? { ...p, models: p.models.map((m, i) => (i === idx ? cleanMerge(m, patch) : m)) } : p)),
    }));

  const addProvider = () => {
    const id = newId();
    mutate((c) => ({
      ...c,
      providers: [...c.providers, { id, name: '新供应商', dialect: 'openai', baseUrl: '', apiKey: '', models: [] }],
    }));
    setSelectedId(id);
    setTestResult(null);
  };
  const removeProvider = (id: string) => {
    mutate((c) => ({ ...c, providers: c.providers.filter((p) => p.id !== id) }));
    if (selectedId === id) setSelectedId(null);
  };

  const fetchModels = async (p: Provider) => {
    setNotice(null);
    try {
      const res = await fetch(`${base()}/api/llm-config/fetch-models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // v1 兼容的 source 参数：openai 协议按 baseUrl 是否 deepseek 报 source，服务端只用它定缺省地址
        body: JSON.stringify({ source: p.dialect === 'openai' && p.baseUrl.includes('deepseek') ? 'deepseek' : p.dialect, apiKey: p.apiKey, baseUrl: p.baseUrl || undefined, providerId: p.id }),
      });
      const data = (await res.json()) as { models?: string[]; error?: string };
      if (data.error || !res.ok || !data.models?.length) {
        setNotice({ kind: 'error', text: `「${p.name}」拉取模型失败：${data.error ?? (res.ok ? '返回为空' : res.status)}——检查 Key / 地址 / 网络` });
        return;
      }
      // 不直接入列表：弹窗让用户勾选要加入的（服务方列表可能很长）
      setPickModels({ providerId: p.id, fetched: data.models });
    } catch (e) {
      setNotice({ kind: 'error', text: `拉取模型失败：${String(e)}` });
    }
  };

  const testConnection = async (p: Provider) => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`${base()}/api/llm-config/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: p.id,
          dialect: p.dialect,
          ...(p.apiKey && !p.apiKey.includes('...') ? { apiKey: p.apiKey } : {}),
          ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
          ...(p.headers ? { headers: p.headers } : {}),
          ...(p.models[0]?.id ? { model: p.models[0].id } : {}),
        }),
      });
      const data = (await res.json()) as { ok: boolean; latencyMs?: number; model?: string; error?: string };
      setTestResult(
        data.ok
          ? { ok: true, text: `连通 ✓ ${data.model}（${data.latencyMs} ms）` }
          : { ok: false, text: `失败：${data.error ?? '未知错误'}` },
      );
    } catch (e) {
      setTestResult({ ok: false, text: `失败：${String(e)}` });
    } finally {
      setTesting(false);
    }
  };

  const onSave = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${base()}/api/llm-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providers: cfg.providers, highModel: cfg.highModel, lowModel: cfg.lowModel, roles: cfg.roles ?? {}, media: cfg.media ?? {},
          ...(cfg.usdToCny !== undefined ? { usdToCny: cfg.usdToCny } : {}),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      setDirty(false);
      setNotice({ kind: 'ok', text: '已保存，模拟器约 1 秒内自动加载新配置，无需重启。' });
    } catch (e) {
      setNotice({ kind: 'error', text: `保存失败：${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  // ---- 全局策略（cfg 内）的编辑 ----
  const modelOptions = cfg.providers.flatMap((p) => p.models.map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}${m.vision ? '（能看图）' : ''}` })));
  const visionOptions = cfg.providers.flatMap((p) =>
    p.models.filter((m) => m.vision === true).map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}` })),
  );
  const modelLabel = (ref: string | undefined): string => (ref ? modelOptions.find((o) => o.ref === ref)?.label ?? ref : '（未选）');
  const setRole = (id: LlmRoleId, v: string) =>
    mutate((c) => {
      const roles = { ...(c.roles ?? {}) };
      if (v) roles[id] = v;
      else delete roles[id];
      return { ...c, roles };
    });
  /** 某环节在全局层的生效值（世界段「跟随全局」的说明用）。 */
  const globalRoleLabel = (id: LlmRoleId): string => {
    const meta = LLM_ROLES.find((r) => r.id === id)!;
    const v = cfg.roles?.[id];
    if (!v) return `默认（${meta.defaultChoice === 'high' ? 'High' : 'Low'} 档）`;
    if (v === 'high') return 'High 档';
    if (v === 'low') return 'Low 档';
    return modelLabel(v);
  };

  // ---- 世界策略（policy）的编辑 ----
  const mutatePolicy = (fn: (p: LlmWorldPolicy) => LlmWorldPolicy) => {
    setPolicy((p) => fn(p ?? {}));
    setPolicyDirty(true);
    setPolicyMsg(null);
  };
  const setPolicyTier = (k: 'highModel' | 'lowModel', v: string) =>
    mutatePolicy((p) => {
      const next = { ...p };
      if (v) next[k] = v;
      else delete next[k];
      return next;
    });
  const setPolicyRole = (id: LlmRoleId, v: string) =>
    mutatePolicy((p) => {
      const roles = { ...(p.roles ?? {}) };
      if (v) roles[id] = v;
      else delete roles[id];
      const next = { ...p };
      if (Object.keys(roles).length) next.roles = roles;
      else delete next.roles;
      return next;
    });
  const setPolicyMedia = (key: 'captionEnabled' | 'directVision', v: boolean | undefined) =>
    mutatePolicy((p) => {
      const media = { ...(p.media ?? {}) };
      if (v === undefined) delete media[key];
      else media[key] = v;
      const next = { ...p };
      if (Object.keys(media).length) next.media = media;
      else delete next.media;
      return next;
    });
  const savePolicy = async () => {
    setPolicyBusy(true);
    setPolicyMsg(null);
    try {
      const res = await fetch(`${base()}/api/llm-policy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(policy ?? {}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPolicyDirty(false);
      setPolicyMsg('已保存本世界策略，模拟器自动热载。');
    } catch (e) {
      setPolicyMsg(`保存失败：${String(e)}`);
    } finally {
      setPolicyBusy(false);
    }
  };
  const toggleModelOpen = (key: string) =>
    setOpenModels((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  /** 全局层看图模型的一句话（本世界作用域「跟随全局」的说明用）。 */
  const gv = cfg.roles?.vision;
  const globalVisionLabel = gv && gv !== 'high' && gv !== 'low' ? modelLabel(gv) : '未选择';

  /** 作用域切换（全局设定 / 本世界），策略卡与看图能力卡共用同一控件样式。 */
  const scopeToggle = (value: 'global' | 'world', onChange: (s: 'global' | 'world') => void) => (
    <div className="flex shrink-0 rounded-lg overflow-hidden border border-(--border)">
      {(['global', 'world'] as const).map((s) => (
        <button
          key={s}
          className={`px-3 py-1 text-xs whitespace-nowrap cursor-pointer disabled:opacity-50 ${value === s ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
          disabled={s === 'world' && !world.id}
          onClick={() => onChange(s)}
        >
          {s === 'global' ? '全局设定' : `本世界${world.name || world.id ? `（${world.name || world.id}）` : ''}`}
        </button>
      ))}
    </div>
  );

  /** 本世界作用域的保存按钮 + 脏标（策略卡与看图能力卡各自显示；保存的是同一份 llm-policy.json）。 */
  const policySaveControls = (
    <>
      {policyDirty && <span className="text-(--pink) text-[11px]">●</span>}
      <button className={`${btnPrimary} ml-auto`} disabled={policyBusy || !policyDirty || !policy} onClick={() => void savePolicy()}>
        {policyBusy ? '保存中…' : '保存本世界设置'}
      </button>
    </>
  );

  const policyMsgLine = policyMsg && (
    <div className="text-[11px]" style={{ color: policyMsg.startsWith('保存失败') || policyMsg.startsWith('读取') ? 'var(--pink)' : 'var(--green)' }}>{policyMsg}</div>
  );

  /** 看图模型下拉：不走档位，只列勾了「能看图」的模型，直接选具体哪一个。空态在控件内表达（禁用态下拉），不换成提示文字。 */
  const visionSelect = (value: string, onChange: (v: string) => void, emptyLabel: string) => {
    const listed = visionOptions.map((o) => o.ref);
    const empty = visionOptions.length === 0 && !value;
    return (
      <div className="flex items-center gap-2 pl-5">
        <span className={`${lbl} shrink-0`}>看图用的模型</span>
        <select className={`${input} flex-1 disabled:opacity-60`} value={value} disabled={empty} onChange={(e) => onChange(e.target.value)}>
          <option value="">{empty ? '暂无能看图的模型' : emptyLabel}</option>
          {visionOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
          {value && !listed.includes(value) && (
            <option value={value}>
              {value === 'high' || value === 'low'
                ? `${value === 'high' ? 'High' : 'Low'} 档（旧设置，请改选具体模型）`
                : `${modelLabel(value)}（未勾能看图，将不可用）`}
            </option>
          )}
        </select>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="px-3 py-2 border-b border-(--border) text-xs flex flex-wrap items-center gap-2">
        <span className="whitespace-nowrap"><i className="ri-key-2-line" /> LLM 接入配置</span>
        {(dirty || policyDirty) && <span className="text-(--pink) text-[11px] whitespace-nowrap">● 未保存</span>}
        <span className={`${lbl} ml-auto whitespace-nowrap`}>美元汇率</span>
        <input
          className={`${input} w-14 tabular-nums`}
          value={cfg.usdToCny ?? ''}
          placeholder={String(DEFAULT_USD_TO_CNY)}
          title="美元计价的模型折算成元用（资费估算与预算判断）；留空用缺省"
          onChange={(e) => {
            const raw = e.target.value.trim();
            const n = Number(raw);
            mutate((c) => {
              const next = { ...c };
              if (raw && Number.isFinite(n) && n > 0) next.usdToCny = n;
              else delete next.usdToCny;
              return next;
            });
          }}
        />
        <span className={`${lbl} whitespace-nowrap`}>保存后立即生效，无需重启模拟器</span>
      </div>

      {notice && (
        <div
          className="mx-3 mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
          style={{ borderColor: notice.kind === 'error' ? 'var(--pink)' : 'var(--green)', color: notice.kind === 'error' ? 'var(--pink)' : 'var(--green)' }}
        >
          <span className="flex-1">{notice.text}</span>
          <button className="cursor-pointer opacity-70 hover:opacity-100" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {/* 左栏：供应商列表 */}
        <div className="w-44 shrink-0 border-r border-(--border) flex flex-col">
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {cfg.providers.map((p) => (
              <button
                key={p.id}
                className={`w-full text-left px-2 py-1.5 rounded text-xs cursor-pointer border ${selectedId === p.id ? 'border-(--blue) bg-(--chip)' : 'border-transparent hover:bg-(--chip)'}`}
                onClick={() => { setSelectedId(p.id); setTestResult(null); setShowKey(false); }}
              >
                <div className="truncate">{p.name || '（未命名）'}</div>
                <div className={`${lbl} truncate`}>{DIALECTS.find((d) => d.value === p.dialect)?.label ?? p.dialect} · {p.models.length} 模型</div>
              </button>
            ))}
            {!cfg.providers.length && <div className={`${lbl} p-2`}>还没有供应商</div>}
          </div>
          <div className="p-2 border-t border-(--border)">
            <button className={`${btn} w-full`} onClick={addProvider}>+ 添加供应商</button>
          </div>
        </div>

        {/* 右栏：供应商详情 + 全局缺省 + 当前世界策略 */}
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {provider && (
            <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input className={`${input} flex-1 min-w-28`} value={provider.name} placeholder="显示名" onChange={(e) => setProvider(provider.id, { name: e.target.value })} />
                <span className={`${lbl} shrink-0 whitespace-nowrap`}>API 协议</span>
                <select className={input} value={provider.dialect} onChange={(e) => setProvider(provider.id, { dialect: e.target.value as LlmDialect })}>
                  {DIALECTS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
                <button className="text-(--pink) text-xs cursor-pointer whitespace-nowrap shrink-0" title="删除该供应商" onClick={() => removeProvider(provider.id)}>✕ 删除</button>
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>Base URL</span>
                <input className={`${input} flex-1`} value={provider.baseUrl} placeholder="留空 = 用该协议的官方地址" onChange={(e) => setProvider(provider.id, { baseUrl: e.target.value })} />
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>API Key</span>
                <input
                  className={`${input} flex-1`}
                  type={showKey ? 'text' : 'password'}
                  value={provider.apiKey}
                  placeholder="sk-…"
                  title="已保存的 Key 以掩码回显；不修改则保存时保留原 Key"
                  onChange={(e) => setProvider(provider.id, { apiKey: e.target.value })}
                />
                <button className={btn} onClick={() => setShowKey((v) => !v)}>{showKey ? '隐藏' : '显示'}</button>
              </div>

              <details open={!!provider.budget}>
                <summary className={`${lbl} cursor-pointer`}>
                  预算（这一家的花销上限；超限自动停用这家、还有额度的家顶上）{provider.budget ? ` · 每日 ${provider.budget.dailyCost ?? '不限'} / 总额 ${provider.budget.totalCost ?? '不限'}` : ' · 未设'}
                </summary>
                <div className="mt-1.5 rounded-lg bg-(--panel2) border border-(--border) p-2 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap`}>每日上限（元）</span>
                    <input
                      className={`${input} w-24 tabular-nums`}
                      value={provider.budget?.dailyCost ?? ''}
                      placeholder="不限"
                      title="按真实自然日的估算花销；到线这家当天停用，过 0 点自动恢复"
                      onChange={(e) => {
                        const n = Number(e.target.value.trim());
                        const b: LlmProviderBudget = {};
                        if (e.target.value.trim() && Number.isFinite(n) && n > 0) b.dailyCost = n;
                        if (provider.budget?.totalCost !== undefined) b.totalCost = provider.budget.totalCost;
                        if (provider.budget?.sinceMs !== undefined) b.sinceMs = provider.budget.sinceMs;
                        setProvider(provider.id, { budget: b.dailyCost !== undefined || b.totalCost !== undefined ? b : undefined });
                      }}
                    />
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap text-right`}>总额上限（元）</span>
                    <input
                      className={`${input} w-24 tabular-nums`}
                      value={provider.budget?.totalCost ?? ''}
                      placeholder="不限"
                      title="自「累计起点」以来的估算花销；到线这家停用，调大或重置累计即恢复"
                      onChange={(e) => {
                        const n = Number(e.target.value.trim());
                        const b: LlmProviderBudget = {};
                        if (provider.budget?.dailyCost !== undefined) b.dailyCost = provider.budget.dailyCost;
                        if (e.target.value.trim() && Number.isFinite(n) && n > 0) b.totalCost = n;
                        if (provider.budget?.sinceMs !== undefined) b.sinceMs = provider.budget.sinceMs;
                        setProvider(provider.id, { budget: b.dailyCost !== undefined || b.totalCost !== undefined ? b : undefined });
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap`}>累计起点</span>
                    <span className={lbl}>
                      {provider.budget?.sinceMs ? new Date(provider.budget.sinceMs).toLocaleString() : '（全部历史）'}
                    </span>
                    <button
                      className={btn}
                      disabled={provider.budget?.totalCost === undefined}
                      title="把总额的累计起点重置到现在（相当于给这家重新开一池额度）"
                      onClick={() => setProvider(provider.id, { budget: { ...(provider.budget ?? {}), sinceMs: Date.now() } })}
                    >
                      重置累计
                    </button>
                    <span className={lbl}>金额按估算口径（模型价 × token）；未定价的模型不计钱、也进不了预算判断。</span>
                  </div>
                </div>
              </details>

              <details>
                <summary className={`${lbl} cursor-pointer`}>自定义请求头（走网关/中转需要额外请求头时用）{provider.headers && Object.keys(provider.headers).length ? ` · ${Object.keys(provider.headers).length} 条` : ''}</summary>
                <div className="mt-1.5 rounded-lg bg-(--panel2) border border-(--border) p-2">
                  <HeadersEditor key={provider.id} value={provider.headers} onChange={(h) => setProvider(provider.id, { headers: h })} />
                </div>
              </details>

              <details open={showDefaults} onToggle={(e) => setShowDefaults((e.target as HTMLDetailsElement).open)}>
                <summary className={`${lbl} cursor-pointer`}>供应商默认参数（该供应商全部模型的默认，模型级可覆盖）</summary>
                <div className="mt-1.5 rounded-lg bg-(--panel2) border border-(--border) p-2">
                  <ParamsEditor value={provider.defaults} onChange={(d) => setProvider(provider.id, { defaults: d })} />
                </div>
              </details>

              {/* 模型列表 */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`${lbl} whitespace-nowrap`}>模型（{provider.models.length}）</span>
                  <button className={`${btn} whitespace-nowrap shrink-0`} onClick={() => void fetchModels(provider)}>拉取模型</button>
                  <button className={`${btn} whitespace-nowrap shrink-0`} onClick={() => setProvider(provider.id, { models: [...provider.models, { id: '' }] })}>+ 手动添加</button>
                  <span className="ml-auto" />
                  <button className={`${btn} whitespace-nowrap shrink-0`} disabled={testing} onClick={() => void testConnection(provider)}>
                    {testing ? '测试中…' : '测试连接'}
                  </button>
                </div>
                {testResult && (
                  <div className="text-xs" style={{ color: testResult.ok ? 'var(--green)' : 'var(--pink)' }}>{testResult.text}</div>
                )}
                {provider.models.map((m, i) => {
                  const key = `${provider.id}:${i}`;
                  const open = openModels.has(key);
                  const paramCount = m.params ? Object.keys(m.params).length : 0;
                  const builtin = lookupPriceTable(priceTable, m.id);
                  const cur = m.pricing?.currency === 'USD' ? '$' : '¥';
                  const hasAuthorPrice = m.pricing !== undefined;
                  // 价格一眼态：作者价 > 官方价（灰，来自随项目维护的资费表）> 未定价（粉）。
                  const priceState = hasAuthorPrice
                    ? { text: `${cur}${m.pricing!.inputPerM ?? 0}/${cur}${m.pricing!.outputPerM ?? 0}`, color: 'var(--green)' }
                    : builtin
                      ? { text: `官方价 ${builtin.currency === 'USD' ? '$' : '¥'}${builtin.inputPerM}/${builtin.outputPerM}`, color: 'var(--dim)' }
                      : { text: '未定价', color: 'var(--pink)' };
                  const setPricing = (patch: { inputPerM?: number | undefined; outputPerM?: number | undefined; currency?: 'CNY' | 'USD' }): void => {
                    const merged = { ...(m.pricing ?? {}), ...patch };
                    const p: LlmPricing = {};
                    if (typeof merged.inputPerM === 'number') p.inputPerM = merged.inputPerM;
                    if (typeof merged.outputPerM === 'number') p.outputPerM = merged.outputPerM;
                    if (merged.currency === 'USD' || merged.currency === 'CNY') p.currency = merged.currency;
                    setModel(provider.id, i, { pricing: p.inputPerM !== undefined || p.outputPerM !== undefined ? p : undefined });
                  };
                  return (
                    <div key={key} className="rounded border border-(--border) px-2 py-1.5 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input className={`${input} flex-1 min-w-32 font-mono`} value={m.id} placeholder="模型 id" onChange={(e) => setModel(provider.id, i, { id: e.target.value })} />
                        <input className={`${input} w-28 shrink-0`} value={m.label ?? ''} placeholder="显示名" onChange={(e) => setModel(provider.id, i, { label: e.target.value || undefined })} />
                        <span className="text-[10px] whitespace-nowrap tabular-nums" style={{ color: priceState.color }} title="每百万 token 的 输入价/输出价（资费估算与预算判断用）。灰色官方价=没填时按官方牌价估算；展开「参数」可填实际价（走网关/代理商时）">
                          {priceState.text}
                        </span>
                        <Checkbox
                          checked={m.vision === true}
                          title="能力标记：这个模型能接收图片输入（图片描述环节与「内容生成模型直接看图」的前提）"
                          onChange={(on) => setModel(provider.id, i, { vision: on || undefined })}
                        >
                          <span className={`${lbl} whitespace-nowrap`}>能看图</span>
                        </Checkbox>
                        <button
                          className={`${btn} w-24 inline-flex items-center justify-center gap-1`}
                          onClick={() => toggleModelOpen(key)}
                          title="该模型专属的参数覆盖与价格"
                        >
                          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
                          参数
                          {paramCount > 0 && <span className="text-[10px] text-(--blue)">{paramCount}</span>}
                        </button>
                        <button className="text-(--pink) text-xs cursor-pointer" onClick={() => setProvider(provider.id, { models: provider.models.filter((_, j) => j !== i) })}>✕</button>
                      </div>
                      {open && (
                        <div className="rounded-lg bg-(--panel2) border border-(--border) p-2 space-y-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`${lbl} shrink-0`}>价格（每百万 token）</span>
                            <span className={lbl}>输入</span>
                            <input
                              className={`${input} w-20 tabular-nums`}
                              value={m.pricing?.inputPerM ?? ''}
                              placeholder={builtin ? String(builtin.inputPerM) : '—'}
                              onChange={(e) => { const n = Number(e.target.value.trim()); setPricing({ inputPerM: e.target.value.trim() && Number.isFinite(n) && n >= 0 ? n : undefined }); }}
                            />
                            <span className={lbl}>输出</span>
                            <input
                              className={`${input} w-20 tabular-nums`}
                              value={m.pricing?.outputPerM ?? ''}
                              placeholder={builtin ? String(builtin.outputPerM) : '—'}
                              onChange={(e) => { const n = Number(e.target.value.trim()); setPricing({ outputPerM: e.target.value.trim() && Number.isFinite(n) && n >= 0 ? n : undefined }); }}
                            />
                            <select
                              className={input}
                              value={m.pricing?.currency ?? 'CNY'}
                              onChange={(e) => setPricing({ currency: e.target.value === 'USD' ? 'USD' : 'CNY' })}
                              title="计价币种（美元按顶栏汇率折算成元）"
                            >
                              <option value="CNY">元</option>
                              <option value="USD">美元</option>
                            </select>
                            {builtin && !hasAuthorPrice && (
                              <button
                                className={btn}
                                title={`采用官方牌价（${builtin.currency === 'USD' ? '$' : '¥'}${builtin.inputPerM}/${builtin.outputPerM}，截至 ${priceTable?.asOf ?? ''}）到这里再按需改——走网关/代理商价格不同时自己填`}
                                onClick={() => setModel(provider.id, i, { pricing: { inputPerM: builtin.inputPerM, outputPerM: builtin.outputPerM, currency: builtin.currency } })}
                              >
                                采用官方价
                              </button>
                            )}
                            {!builtin && !hasAuthorPrice && <span className="text-[10px] text-(--pink)">未定价：用量只显示 token 不显示钱，也进不了预算判断</span>}
                          </div>
                          <ParamsEditor value={m.params} onChange={(pp) => setModel(provider.id, i, { params: pp })} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!provider && <div className={lbl}>左侧选择一个供应商，或点「+ 添加供应商」。</div>}

          {/* 策略卡（单卡片）：左上角切换「全局设定 / 本世界」。全局所有世界共用；本世界逐项覆盖（llm-policy.json）。 */}
          <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {scopeToggle(scope, setScope)}
              <span className={`${lbl} flex-1 min-w-32`}>
                {scope === 'global' ? '所有世界共用；切「本世界」可逐项覆盖' : '只对这个世界生效；未覆盖的项跟随全局设定'}
              </span>
              {scope === 'world' && policySaveControls}
            </div>
            {scope === 'world' && policyMsgLine}
            {scope === 'world' && !policy && world.id && <div className={lbl}>加载中…</div>}
            {(scope === 'global' || policy) && (
              <>
                <div className={lbl}>模型档位：High 给重要任务、Low 给高频的轻量任务；调用环节未单独指定时按档位取模型</div>
                {(['highModel', 'lowModel'] as const).map((k) => (
                  <div key={k} className="flex items-center gap-2">
                    <span className={`${lbl} w-10`}>{k === 'highModel' ? 'High' : 'Low'}</span>
                    <select
                      className={`${input} flex-1`}
                      value={scope === 'global' ? cfg[k] : policy?.[k] ?? ''}
                      onChange={(e) => (scope === 'global' ? mutate((c) => ({ ...c, [k]: e.target.value })) : setPolicyTier(k, e.target.value))}
                    >
                      <option value="">{scope === 'global' ? '（未选）' : `跟随全局（当前：${modelLabel(cfg[k])}）`}</option>
                      {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                    </select>
                  </div>
                ))}
                <div className={`${lbl} pt-1 border-t border-(--border)`}>调用环节：模拟器里每一类用到大模型的工作，各选档位或指定具体模型</div>
                {LLM_ROLES.filter((r) => r.id !== 'vision').map((r) => (
                  <div key={r.id} className="flex items-center gap-2">
                    <span className={`${lbl} w-16 shrink-0`} title={r.description}>{r.name}</span>
                    <select
                      className={`${input} flex-1`}
                      value={scope === 'global' ? cfg.roles?.[r.id] ?? '' : policy?.roles?.[r.id] ?? ''}
                      onChange={(e) => (scope === 'global' ? setRole(r.id, e.target.value) : setPolicyRole(r.id, e.target.value))}
                    >
                      <option value="">
                        {scope === 'global' ? `默认（${r.defaultChoice === 'high' ? 'High 档' : 'Low 档'}）` : `跟随全局（当前：${globalRoleLabel(r.id)}）`}
                      </option>
                      <option value="high">High 档</option>
                      <option value="low">Low 档</option>
                      {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                    </select>
                  </div>
                ))}
              </>
            )}
          </div>

          {/* 看图能力卡（独立于策略卡，自带作用域切换）：视觉补齐开关 + 看图模型 + 直接看图开关。 */}
          <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold shrink-0 whitespace-nowrap">看图能力</span>
              {scopeToggle(visionScope, setVisionScope)}
              {visionScope === 'world' && policySaveControls}
            </div>
            <div className={lbl}>
              {visionScope === 'global' ? '两项默认关闭；所有世界共用，切「本世界」可单独覆盖' : '只对这个世界生效；未覆盖的项跟随全局设定'}
            </div>
            {visionScope === 'world' && policyMsgLine}
            {visionScope === 'world' && !policy && world.id && <div className={lbl}>加载中…</div>}
            {(visionScope === 'global' || policy) &&
              MEDIA_SWITCHES.map((s) => {
                const effective = visionScope === 'global' ? cfg.media?.[s.key] === true : (policy?.media?.[s.key] ?? cfg.media?.[s.key]) === true;
                const overridden = visionScope === 'world' && policy?.media?.[s.key] !== undefined;
                return (
                  <div key={s.key} className="space-y-1">
                    <div className="flex items-start gap-2">
                      <Checkbox
                        className="items-start"
                        checked={effective}
                        onChange={(on) =>
                          visionScope === 'global'
                            ? mutate((c) => ({ ...c, media: { ...(c.media ?? {}), [s.key]: on } }))
                            : setPolicyMedia(s.key, on)
                        }
                      >
                        <span className="text-xs">{s.label}<span className={lbl}>{s.desc}</span></span>
                      </Checkbox>
                      {visionScope === 'world' && (
                        overridden ? (
                          <button className="text-[11px] text-(--blue) cursor-pointer hover:underline shrink-0" onClick={() => setPolicyMedia(s.key, undefined)}>
                            清除覆盖，跟随全局
                          </button>
                        ) : (
                          <span className="text-[11px] text-(--dim) opacity-70 shrink-0">跟随全局中</span>
                        )
                      )}
                    </div>
                    {s.key === 'captionEnabled' && (
                      visionScope === 'global'
                        ? visionSelect(cfg.roles?.vision ?? '', (v) => setRole('vision', v), '（未选择）')
                        : visionSelect(policy?.roles?.vision ?? '', (v) => setPolicyRole('vision', v), `跟随全局（当前：${globalVisionLabel}）`)
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button className={btnPrimary} disabled={busy || !dirty} onClick={() => void onSave()}>
          {busy ? '保存中…' : dirty ? '保存全局设定' : '全局已保存 ✓'}
        </button>
        <span className={lbl}>全局设定与本世界设置各自保存；保存后模拟器自动加载，无需重启</span>
      </div>

      {pickModels && (() => {
        const p = cfg.providers.find((x) => x.id === pickModels.providerId);
        if (!p) return null;
        return (
          <ModelPickModal
            title={`「${p.name}」拉取到 ${pickModels.fetched.length} 个模型，勾选要加入的`}
            fetched={pickModels.fetched}
            existing={new Set(p.models.map((m) => m.id))}
            onConfirm={(ids) => {
              setProvider(p.id, { models: [...p.models, ...ids.map((id): LlmModelEntry => ({ id }))] });
              setPickModels(null);
              setNotice({ kind: 'ok', text: `已加入 ${ids.length} 个模型，保存后生效。` });
            }}
            onClose={() => setPickModels(null)}
          />
        );
      })()}
    </div>
  );
}
