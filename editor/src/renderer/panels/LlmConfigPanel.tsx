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

/**
 * LLM 接入配置面板（设计 docs/llm-layer/m5-editor-design.md §8）：管理 data/llm-config.json（v2）。
 * 左右两栏照「供应商 → 模型 → 参数」三层：左栏供应商列表，右栏接入信息 + 自定义请求头 +
 * 供应商默认参数 + 模型列表（能看图标记 / 逐模型参数覆盖）；下方档位与调用环节（含视觉描述环节
 * 与媒体两开关）。参数控件一律「启用开关 + 值」——不启用就不发该参数、用服务方默认。
 * 保存经编辑器后端代理 admin（GET key 打码、PUT 保留未改旧 key）；模拟器监听配置文件，保存即热载。
 */

type Provider = LlmProviderEntry;
type LlmConfig = LlmConfigFile;

const DIALECTS: Array<{ value: LlmDialect; label: string }> = [
  { value: 'openai', label: 'OpenAI 兼容（DeepSeek/网关）' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google' },
];

const EFFORTS: LlmReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

const base = (): string => window.editor.backendUrl;
const newId = (): string => (globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2, 10)}`);

const inp = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text)';
const lbl = 'text-[11px] text-(--dim)';
const btn = 'px-2 py-0.5 text-xs rounded bg-(--chip) border border-(--border) cursor-pointer hover:border-(--blue)';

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
        <label className="flex items-center gap-1.5 w-32 shrink-0 cursor-pointer" title={hint}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => (e.target.checked ? set({ [key]: defaultVal } as Partial<LlmCallParams>) : set({}, key))}
          />
          <span className={lbl}>{label}</span>
        </label>
        {enabled ? control : <span className="text-[11px] text-(--dim) opacity-60">用服务方默认</span>}
      </div>
    );
  };
  const num = (key: keyof LlmCallParams, step: number, min?: number, max?: number) => (
    <input
      className={`${inp} w-28`}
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
      {row('stream', '流式输出', <span className={lbl}>开（长产出不被网关掐断）</span>, true, '流式接收再聚合，结果与非流式相同')}
      {row('timeoutMs', '超时 (ms)', num('timeoutMs', 1000, 1000), 120000)}
      {row('maxRetries', '自动重试', num('maxRetries', 1, 0, 5), 2, '仅 429/5xx/网络错误，指数退避；不启用=不重试')}
      {row('temperature', '温度', num('temperature', 0.1, 0, 2), 1)}
      {row('topP', 'Top-P', num('topP', 0.05, 0, 1), 1)}
      {row('maxOutputTokens', '最大输出', num('maxOutputTokens', 256, 1), 4096, '输出上限缺省；各环节的业务上限仍优先')}
      {row(
        'reasoningEffort',
        '思考强度',
        <select className={inp} value={p.reasoningEffort ?? 'medium'} onChange={(e) => set({ reasoningEffort: e.target.value as LlmReasoningEffort })}>
          {EFFORTS.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>,
        'medium',
        '支持推理的模型才生效；none=关闭思考',
      )}
      {row('strictTools', '严格工具模式', <span className={lbl}>开（API 端强制工具入参合 schema；Google 不支持则忽略）</span>, true)}
    </div>
  );
}

/** 自定义请求头编辑（走网关/反代的鉴权与路由头）。 */
function HeadersEditor({ value, onChange }: { value: Record<string, string> | undefined; onChange: (h: Record<string, string> | undefined) => void }) {
  const entries = Object.entries(value ?? {});
  const apply = (list: Array<[string, string]>) => {
    const obj = Object.fromEntries(list.filter(([k]) => k));
    onChange(Object.keys(obj).length ? obj : undefined);
  };
  return (
    <div className="space-y-1">
      {entries.map(([k, v], i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input className={`${inp} w-40`} value={k} placeholder="Header 名" onChange={(e) => apply(entries.map((kv, j) => (j === i ? [e.target.value, kv[1]] : kv)))} />
          <input className={`${inp} flex-1`} value={v} placeholder="值" onChange={(e) => apply(entries.map((kv, j) => (j === i ? [kv[0], e.target.value] : kv)))} />
          <button className="text-(--pink) text-xs cursor-pointer" onClick={() => apply(entries.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className={btn} onClick={() => apply([...entries, ['', '']])}>+ 加请求头</button>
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
      providers: [...c.providers, { id, name: '新提供商', dialect: 'openai', baseUrl: '', apiKey: '', models: [] }],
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
        // v1 兼容的 source 参数：openai 方言按 baseUrl 是否 deepseek 报 source，服务端只用它定缺省地址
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
      setNotice({ kind: 'ok', text: '已保存。模拟器监听配置文件，约 1 秒内自动热载，无须重启。' });
    } catch (e) {
      setNotice({ kind: 'error', text: `保存失败：${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const modelOptions = cfg.providers.flatMap((p) => p.models.map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}${m.vision ? ' 👁' : ''}` })));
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
        <span className={`${lbl} ml-auto`}>data/llm-config.json · 保存即热载</span>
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
                <input className={`${inp} flex-1`} value={provider.name} placeholder="显示名" onChange={(e) => setProvider(provider.id, { name: e.target.value })} />
                <select className={inp} value={provider.dialect} onChange={(e) => setProvider(provider.id, { dialect: e.target.value as LlmDialect })}>
                  {DIALECTS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
                <button className="text-(--pink) text-xs cursor-pointer" title="删除该供应商" onClick={() => removeProvider(provider.id)}>✕ 删除</button>
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>Base URL</span>
                <input className={`${inp} flex-1`} value={provider.baseUrl} placeholder="留空=该方言官方默认" onChange={(e) => setProvider(provider.id, { baseUrl: e.target.value })} />
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>API Key</span>
                <input
                  className={`${inp} flex-1`}
                  type={showKey ? 'text' : 'password'}
                  value={provider.apiKey}
                  placeholder="sk-…（打码即未改、保留原 key）"
                  onChange={(e) => setProvider(provider.id, { apiKey: e.target.value })}
                />
                <button className={btn} onClick={() => setShowKey((v) => !v)}>{showKey ? '隐藏' : '显示'}</button>
              </div>

              <details>
                <summary className={`${lbl} cursor-pointer`}>自定义请求头（走网关/反代时用）{provider.headers && Object.keys(provider.headers).length ? ` · ${Object.keys(provider.headers).length} 条` : ''}</summary>
                <div className="mt-1.5">
                  <HeadersEditor value={provider.headers} onChange={(h) => setProvider(provider.id, { headers: h })} />
                </div>
              </details>

              <details open={showDefaults} onToggle={(e) => setShowDefaults((e.target as HTMLDetailsElement).open)}>
                <summary className={`${lbl} cursor-pointer`}>供应商默认参数（该供应商全部模型的缺省，模型级可覆盖）</summary>
                <div className="mt-1.5">
                  <ParamsEditor value={provider.defaults} onChange={(d) => setProvider(provider.id, { defaults: d })} />
                </div>
              </details>

              {/* 模型列表 */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className={lbl}>模型（{provider.models.length}）</span>
                  <button className={btn} onClick={() => void fetchModels(provider)}>拉取模型</button>
                  <button className={btn} onClick={() => setProvider(provider.id, { models: [...provider.models, { id: '' }] })}>+ 手填模型</button>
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
                  return (
                    <div key={key} className="rounded border border-(--border) px-2 py-1.5 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <input className={`${inp} flex-1 font-mono`} value={m.id} placeholder="模型 id" onChange={(e) => setModel(provider.id, i, { id: e.target.value })} />
                        <input className={`${inp} w-28`} value={m.label ?? ''} placeholder="显示名" onChange={(e) => setModel(provider.id, i, { label: e.target.value || undefined })} />
                        <label className="flex items-center gap-1 cursor-pointer" title="能力标记：这个模型能看图（视觉环节与直传的前提）">
                          <input type="checkbox" checked={m.vision === true} onChange={(e) => setModel(provider.id, i, { vision: e.target.checked || undefined })} />
                          <span className={lbl}>能看图</span>
                        </label>
                        <button className={btn} onClick={() => toggleModelOpen(key)} title="逐模型参数覆盖">{openModels.has(key) ? '收起参数' : '参数'}{m.params && Object.keys(m.params).length ? `·${Object.keys(m.params).length}` : ''}</button>
                        <button className="text-(--pink) text-xs cursor-pointer" onClick={() => setProvider(provider.id, { models: provider.models.filter((_, j) => j !== i) })}>✕</button>
                      </div>
                      {openModels.has(key) && (
                        <div className="pl-2 border-l border-(--border)">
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
            <div className={lbl}>档位选择（环节不单独指定时用：High=贵而强，Low=便宜跑量）</div>
            {(['highModel', 'lowModel'] as const).map((k) => (
              <div key={k} className="flex items-center gap-2">
                <span className={`${lbl} w-10`}>{k === 'highModel' ? 'High' : 'Low'}</span>
                <select className={`${inp} flex-1`} value={cfg[k]} onChange={(e) => mutate((c) => ({ ...c, [k]: e.target.value }))}>
                  <option value="">（未选）</option>
                  {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                </select>
              </div>
            ))}
          </div>

          {/* 环节区 + 媒体开关 */}
          <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className={lbl}>调用环节（每个环节各用哪档、或直指某个模型；不选 = 推荐默认）</div>
            {LLM_ROLES.map((r) => (
              <div key={r.id} className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`} title={r.description}>{r.name}</span>
                <select className={`${inp} flex-1`} value={cfg.roles?.[r.id] ?? ''} onChange={(e) => setRole(r.id, e.target.value)}>
                  <option value="">默认（{r.defaultChoice === 'high' ? 'High 档' : 'Low 档'}）</option>
                  <option value="high">High 档</option>
                  <option value="low">Low 档</option>
                  {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                </select>
              </div>
            ))}
            <div className={`${lbl} pt-1 border-t border-(--border)`}>媒体视觉（默认都关，开不开由你定）</div>
            <label className="flex items-start gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.media?.captionEnabled === true}
                onChange={(e) => mutate((c) => ({ ...c, media: { ...(c.media ?? {}), captionEnabled: e.target.checked } }))}
              />
              <span className="text-xs">视觉补齐<span className={lbl}>——给看不见图的写手配眼睛：选图前用「视觉描述」环节的模型把候选图看一遍、产文字描述（该环节须选带「能看图」标记的模型）</span></span>
            </label>
            <label className="flex items-start gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.media?.directVision === true}
                onChange={(e) => mutate((c) => ({ ...c, media: { ...(c.media ?? {}), directVision: e.target.checked } }))}
              />
              <span className="text-xs">写手直接看图<span className={lbl}>——内容生成环节的模型带「能看图」标记时，把候选图直接递给它自己看</span></span>
            </label>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button
          className="px-3 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer disabled:opacity-50"
          disabled={busy || !dirty}
          onClick={() => void onSave()}
        >
          {busy ? '保存中…' : dirty ? '保存配置' : '已保存 ✓'}
        </button>
        <span className={lbl}>保存写入 data/llm-config.json，模拟器自动热载</span>
      </div>
    </div>
  );
}
