import { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import {
  LLM_ROLES,
  type LlmCallParams,
  type LlmConfigFile,
  type LlmDialect,
  type LlmModelEntry,
  type LlmProviderEntry,
  type LlmReasoningEffort,
  type LlmRoleId,
} from '@socialsim/shared';
import { btn, btnPrimary, Checkbox, input } from '../ui.js';

/**
 * LLM 接入配置面板（设计 docs/llm-layer/m5-editor-design.md §8）：管理 data/llm-config.json（v2）。
 * 左右两栏照「供应商 → 模型 → 参数」三层：左栏供应商列表，右栏接入信息 + 自定义请求头 +
 * 供应商默认参数 + 模型列表（能看图标记 / 逐模型参数覆盖）；下方档位与调用环节（含图片描述环节
 * 与看图能力两开关）。参数控件一律「启用开关 + 值」——不启用就不发该参数、用服务方默认。
 * 保存经编辑器后端代理 admin（GET key 掩码、PUT 保留未改旧 key）；模拟器监听配置文件，保存即生效。
 */

type Provider = LlmProviderEntry;
type LlmConfig = LlmConfigFile;

const DIALECTS: Array<{ value: LlmDialect; label: string }> = [
  { value: 'openai', label: 'OpenAI 兼容协议（DeepSeek、各类中转站）' },
  { value: 'openai-responses', label: 'OpenAI Responses 协议（新版官方 API）' },
  { value: 'anthropic', label: 'Anthropic 协议' },
  { value: 'google', label: 'Google 协议' },
];

const EFFORTS: LlmReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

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

export function LlmConfigPanel(_props: IDockviewPanelProps) {
  const [cfg, setCfg] = useState<LlmConfig | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [openModels, setOpenModels] = useState<Set<string>>(new Set());
  const [showDefaults, setShowDefaults] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    void fetch(`${base()}/api/llm-config`)
      .then((r) => r.json())
      .then((c: Partial<LlmConfig>) => {
        const loaded: LlmConfig = { providers: c.providers ?? [], highModel: c.highModel ?? '', lowModel: c.lowModel ?? '', roles: c.roles ?? {}, media: c.media ?? {} };
        setCfg(loaded);
        setSelectedId(loaded.providers[0]?.id ?? null);
      })
      .catch((e) => {
        setCfg({ providers: [], highModel: '', lowModel: '', roles: {}, media: {} });
        setNotice({ kind: 'error', text: `读取配置失败：${String(e)}` });
      });
  }, []);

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
      if (data.error || !res.ok) {
        setNotice({ kind: 'error', text: `「${p.name}」拉取模型失败：${data.error ?? res.status}（检查 Key / 地址 / 网络）` });
        return;
      }
      // 合并不覆盖：已有条目的能看图标记与参数保留，新模型追加
      const existing = new Set(p.models.map((m) => m.id));
      const added = (data.models ?? []).filter((id) => !existing.has(id)).map((id): LlmModelEntry => ({ id }));
      setProvider(p.id, { models: [...p.models, ...added] });
      setNotice({ kind: 'ok', text: `「${p.name}」拉取到 ${data.models?.length ?? 0} 个模型（新增 ${added.length}，已有条目未动）。` });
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
        body: JSON.stringify({ providers: cfg.providers, highModel: cfg.highModel, lowModel: cfg.lowModel, roles: cfg.roles ?? {}, media: cfg.media ?? {} }),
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

  const modelOptions = cfg.providers.flatMap((p) => p.models.map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}${m.vision ? '（能看图）' : ''}` })));
  const setRole = (id: LlmRoleId, v: string) =>
    mutate((c) => {
      const roles = { ...(c.roles ?? {}) };
      if (v) roles[id] = v;
      else delete roles[id];
      return { ...c, roles };
    });

  const toggleModelOpen = (key: string) =>
    setOpenModels((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="px-3 py-2 border-b border-(--border) text-xs flex items-center gap-2">
        <i className="ri-key-2-line" /> LLM 接入配置
        {dirty && <span className="text-(--pink) text-[11px]">● 未保存</span>}
        <span className={`${lbl} ml-auto`}>保存后立即生效，无需重启模拟器</span>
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

        {/* 右栏：供应商详情 + 全局区 */}
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {provider && (
            <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2.5">
              <div className="flex items-center gap-2">
                <input className={`${input} flex-1`} value={provider.name} placeholder="显示名" onChange={(e) => setProvider(provider.id, { name: e.target.value })} />
                <span className={`${lbl} shrink-0`}>API 协议</span>
                <select className={input} value={provider.dialect} onChange={(e) => setProvider(provider.id, { dialect: e.target.value as LlmDialect })}>
                  {DIALECTS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
                <button className="text-(--pink) text-xs cursor-pointer" title="删除该供应商" onClick={() => removeProvider(provider.id)}>✕ 删除</button>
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
                <div className="flex items-center gap-2">
                  <span className={lbl}>模型（{provider.models.length}）</span>
                  <button className={btn} onClick={() => void fetchModels(provider)}>拉取模型</button>
                  <button className={btn} onClick={() => setProvider(provider.id, { models: [...provider.models, { id: '' }] })}>+ 手动添加</button>
                  <span className="ml-auto" />
                  <button className={btn} disabled={testing} onClick={() => void testConnection(provider)}>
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
                  return (
                    <div key={key} className="rounded border border-(--border) px-2 py-1.5 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <input className={`${input} flex-1 font-mono`} value={m.id} placeholder="模型 id" onChange={(e) => setModel(provider.id, i, { id: e.target.value })} />
                        <input className={`${input} w-28`} value={m.label ?? ''} placeholder="显示名" onChange={(e) => setModel(provider.id, i, { label: e.target.value || undefined })} />
                        <Checkbox
                          checked={m.vision === true}
                          title="能力标记：这个模型能接收图片输入（图片描述环节与「内容生成模型直接看图」的前提）"
                          onChange={(on) => setModel(provider.id, i, { vision: on || undefined })}
                        >
                          <span className={lbl}>能看图</span>
                        </Checkbox>
                        <button
                          className={`${btn} w-24 inline-flex items-center justify-center gap-1`}
                          onClick={() => toggleModelOpen(key)}
                          title="该模型专属的参数覆盖"
                        >
                          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
                          参数
                          {paramCount > 0 && <span className="text-[10px] text-(--blue)">{paramCount}</span>}
                        </button>
                        <button className="text-(--pink) text-xs cursor-pointer" onClick={() => setProvider(provider.id, { models: provider.models.filter((_, j) => j !== i) })}>✕</button>
                      </div>
                      {open && (
                        <div className="rounded-lg bg-(--panel2) border border-(--border) p-2">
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

          {/* 档位区 */}
          <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className={lbl}>模型档位：High 给重要任务、Low 给高频的轻量任务；下方调用环节未单独指定时按档位取模型</div>
            {(['highModel', 'lowModel'] as const).map((k) => (
              <div key={k} className="flex items-center gap-2">
                <span className={`${lbl} w-10`}>{k === 'highModel' ? 'High' : 'Low'}</span>
                <select className={`${input} flex-1`} value={cfg[k]} onChange={(e) => mutate((c) => ({ ...c, [k]: e.target.value }))}>
                  <option value="">（未选）</option>
                  {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                </select>
              </div>
            ))}
          </div>

          {/* 环节区 + 看图能力 */}
          <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className={lbl}>调用环节：模拟器里每一类用到大模型的工作。每个环节可选档位或指定具体模型，留空用默认</div>
            {LLM_ROLES.map((r) => (
              <div key={r.id} className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`} title={r.description}>{r.name}</span>
                <select className={`${input} flex-1`} value={cfg.roles?.[r.id] ?? ''} onChange={(e) => setRole(r.id, e.target.value)}>
                  <option value="">默认（{r.defaultChoice === 'high' ? 'High 档' : 'Low 档'}）</option>
                  <option value="high">High 档</option>
                  <option value="low">Low 档</option>
                  {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                </select>
              </div>
            ))}
            <div className={`${lbl} pt-1 border-t border-(--border)`}>看图能力（两项默认关闭）</div>
            <Checkbox
              className="items-start"
              checked={cfg.media?.captionEnabled === true}
              onChange={(on) => mutate((c) => ({ ...c, media: { ...(c.media ?? {}), captionEnabled: on } }))}
            >
              <span className="text-xs">选图前生成图片描述<span className={lbl}>——由「图片描述」环节的模型给候选图生成文字说明，供不能看图的模型选图时参考。该环节须选一个勾了「能看图」的模型</span></span>
            </Checkbox>
            <Checkbox
              className="items-start"
              checked={cfg.media?.directVision === true}
              onChange={(on) => mutate((c) => ({ ...c, media: { ...(c.media ?? {}), directVision: on } }))}
            >
              <span className="text-xs">内容生成模型直接看图<span className={lbl}>——内容生成环节所用模型勾了「能看图」时，候选图直接以图片发给它，由它亲自看图选图</span></span>
            </Checkbox>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button className={btnPrimary} disabled={busy || !dirty} onClick={() => void onSave()}>
          {busy ? '保存中…' : dirty ? '保存配置' : '已保存 ✓'}
        </button>
        <span className={lbl}>保存后模拟器自动加载新配置，无需重启</span>
      </div>
    </div>
  );
}
