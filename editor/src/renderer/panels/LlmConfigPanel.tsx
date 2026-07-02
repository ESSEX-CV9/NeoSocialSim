import { useEffect, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { LLM_ROLES, type LlmConfigFile, type LlmProviderEntry, type LlmProviderSource, type LlmRoleId } from '@socialsim/shared';

/**
 * LLM 配置面板：管理 data/llm-config.json（与社交站 server AgentRunner 同一份规范配置）。
 * 增删改 provider（名称 / 来源 / Base URL / API Key / 模型列表 + 拉取模型）+ 选 High/Low 档
 * + 按调用环节指定模型（每个环节用哪档、或直指某提供商的某个模型）。
 * 经编辑器后端代理社交站 admin llm-config（GET key 打码、PUT 保留未改的旧 key、fetch-models 拉模型）。
 * 存盘即写入 data/llm-config.json，消费方下次读配置时生效。
 */

type Source = LlmProviderSource;
type Provider = LlmProviderEntry;
type LlmConfig = LlmConfigFile;

const SOURCES: Source[] = ['anthropic', 'google', 'openai', 'deepseek'];
const base = (): string => window.editor.backendUrl;
const newId = (): string =>
  (globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2, 10)}`);

export function LlmConfigPanel(_props: IDockviewPanelProps) {
  const [cfg, setCfg] = useState<LlmConfig | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  // 非致命提示（拉模型/保存/读取的成败）走面板内可关闭的提示条，不替换面板。
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    void fetch(`${base()}/api/llm-config`)
      .then((r) => r.json())
      .then((c: Partial<LlmConfig>) =>
        setCfg({ providers: c.providers ?? [], highModel: c.highModel ?? '', lowModel: c.lowModel ?? '', roles: c.roles ?? {} }),
      )
      .catch((e) => {
        // 读取失败也给个可用的空面板 + 提示条，别把整个面板顶成错误文本。
        setCfg({ providers: [], highModel: '', lowModel: '', roles: {} });
        setNotice({ kind: 'error', text: `读取配置失败：${String(e)}` });
      });
  }, []);

  if (!cfg) return <div className="p-3 text-sm text-(--dim)">加载 LLM 配置…</div>;

  const setProvider = (id: string, patch: Partial<Provider>) =>
    setCfg((c) => (c ? { ...c, providers: c.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)) } : c));

  const addProvider = () =>
    setCfg((c) =>
      c
        ? { ...c, providers: [...c.providers, { id: newId(), name: '新提供商', source: 'deepseek', baseUrl: '', apiKey: '', models: [] }] }
        : c,
    );

  const removeProvider = (id: string) =>
    setCfg((c) => (c ? { ...c, providers: c.providers.filter((p) => p.id !== id) } : c));

  /** 设某调用环节的模型选择；空串 = 清掉、回默认档。 */
  const setRole = (id: LlmRoleId, value: string) =>
    setCfg((c) => {
      if (!c) return c;
      const roles = { ...(c.roles ?? {}) };
      if (value) roles[id] = value;
      else delete roles[id];
      return { ...c, roles };
    });

  const fetchModels = async (p: Provider) => {
    const masked = p.apiKey.includes('...'); // 打码=已存的真 key 在服务端，传 providerId 让服务端用它
    if (!p.apiKey && !masked) {
      setNotice({ kind: 'error', text: `「${p.name}」请先填 API Key 再拉取模型。` });
      return;
    }
    setNotice(null);
    try {
      const res = await fetch(`${base()}/api/llm-config/fetch-models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: p.source, apiKey: p.apiKey, baseUrl: p.baseUrl || undefined, providerId: p.id }),
      });
      const data = (await res.json()) as { models?: string[]; error?: string };
      if (data.error || !res.ok) {
        setNotice({ kind: 'error', text: `「${p.name}」拉取模型失败：${data.error ?? res.status}（检查 Key / Base URL / 网络）` });
        return;
      }
      const models = data.models ?? [];
      setProvider(p.id, { models });
      setNotice({ kind: 'ok', text: `「${p.name}」拉取到 ${models.length} 个模型。` });
    } catch (e) {
      setNotice({ kind: 'error', text: `「${p.name}」拉取模型失败：${String(e)}` });
    }
  };

  const onSave = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await fetch(`${base()}/api/llm-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providers: cfg.providers, highModel: cfg.highModel, lowModel: cfg.lowModel, roles: cfg.roles ?? {} }),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setNotice({ kind: 'error', text: `保存失败：${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  // 所有 provider|model 组合（High/Low 档下拉项）。
  const modelOptions = cfg.providers.flatMap((p) => p.models.map((m) => ({ ref: `${p.id}|${m}`, label: `${p.name} / ${m}` })));

  const inp = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text)';
  const lbl = 'text-[11px] text-(--dim)';

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="px-3 py-2 border-b border-(--border) text-xs text-(--text) flex items-center gap-2">
        <i className="ri-key-2-line" /> LLM 配置
        <span className={`${lbl} ml-auto`}>与社交站共用 data/llm-config.json</span>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {notice && (
          <div
            className="flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
            style={{
              borderColor: notice.kind === 'error' ? 'var(--pink)' : 'var(--green)',
              color: notice.kind === 'error' ? 'var(--pink)' : 'var(--green)',
            }}
          >
            <span className="flex-1">{notice.text}</span>
            <button className="cursor-pointer opacity-70 hover:opacity-100" onClick={() => setNotice(null)} title="关闭">✕</button>
          </div>
        )}

        {!cfg.providers.length && <div className={lbl}>还没有提供商。点下方「+ 添加提供商」，填 Key 后拉取模型、再选 High/Low 档。</div>}

        {cfg.providers.map((p) => (
          <div key={p.id} className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
            <div className="flex items-center gap-2">
              <input className={`${inp} flex-1`} value={p.name} onChange={(e) => setProvider(p.id, { name: e.target.value })} placeholder="显示名" />
              <select className={inp} value={p.source} onChange={(e) => setProvider(p.id, { source: e.target.value as Source })}>
                {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button className="text-(--pink) text-xs cursor-pointer" onClick={() => removeProvider(p.id)} title="删除该提供商">✕</button>
            </div>
            <div className="flex items-center gap-2">
              <span className={`${lbl} w-14`}>Base URL</span>
              <input className={`${inp} flex-1`} value={p.baseUrl} onChange={(e) => setProvider(p.id, { baseUrl: e.target.value })} placeholder="留空=官方默认" />
            </div>
            <div className="flex items-center gap-2">
              <span className={`${lbl} w-14`}>API Key</span>
              <input
                className={`${inp} flex-1`}
                value={p.apiKey}
                onChange={(e) => setProvider(p.id, { apiKey: e.target.value })}
                placeholder="sk-…（打码即未改、保留原 key）"
                type="text"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className={`${lbl} w-14`}>模型</span>
              <span className="flex-1 text-xs text-(--dim)">{p.models.length ? p.models.join('、') : '（未拉取）'}</span>
              <button className="px-2 py-0.5 text-xs rounded bg-(--chip) border border-(--border) cursor-pointer" onClick={() => void fetchModels(p)}>拉取模型</button>
            </div>
          </div>
        ))}

        <button className="px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) cursor-pointer" onClick={addProvider}>
          + 添加提供商
        </button>

        <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
          <div className={lbl}>档位选择（普通回帖 / 补水用 Low 档，GM / 核心 NPC 用 High 档）</div>
          <div className="flex items-center gap-2">
            <span className={`${lbl} w-10`}>High</span>
            <select className={`${inp} flex-1`} value={cfg.highModel} onChange={(e) => setCfg({ ...cfg, highModel: e.target.value })}>
              <option value="">（未选）</option>
              {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <span className={`${lbl} w-10`}>Low</span>
            <select className={`${inp} flex-1`} value={cfg.lowModel} onChange={(e) => setCfg({ ...cfg, lowModel: e.target.value })}>
              <option value="">（未选）</option>
              {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
            </select>
          </div>
        </div>

        <div className="rounded-lg border border-(--border) bg-(--panel) p-2.5 space-y-2">
          <div className={lbl}>调用环节（每个环节各用哪档、或直指某个模型；不选 = 推荐默认）</div>
          {LLM_ROLES.map((r) => (
            <div key={r.id} className="flex items-center gap-2">
              <span className={`${lbl} w-14 shrink-0`} title={r.description}>{r.name}</span>
              <select className={`${inp} flex-1`} value={cfg.roles?.[r.id] ?? ''} onChange={(e) => setRole(r.id, e.target.value)}>
                <option value="">默认（{r.defaultChoice === 'high' ? 'High 档' : 'Low 档'}）</option>
                <option value="high">High 档</option>
                <option value="low">Low 档</option>
                {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
              </select>
            </div>
          ))}
          <div className={lbl}>备料=找资料整理给写手；内容生成=扮演角色写帖（预览「真跑一次」同此）；状态回写=判断事件对角色心理的影响。</div>
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button
          className="px-3 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer disabled:opacity-50"
          disabled={busy}
          onClick={() => void onSave()}
        >
          {saved ? '已保存 ✓' : '保存配置'}
        </button>
        <span className={lbl}>保存即写入 data/llm-config.json</span>
      </div>
    </div>
  );
}
