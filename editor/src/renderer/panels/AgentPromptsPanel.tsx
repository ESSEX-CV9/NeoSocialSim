import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { PanelProps } from './types.js';
import type {
  AgentBlockOverride,
  AgentPromptBlockMeta,
  AgentPromptContextSchema,
  AgentPromptsFile,
  AgentPromptSchema,
  AgentPromptToolMeta,
  AgentToolOverride,
} from '@socialsim/shared';

/**
 * Agent 提示词作者覆盖面板（设计 docs/llm-layer/m5-agent-prompt-authoring.md §5）：
 * 逐 agent 上下文、逐块看内置默认 + 改覆盖（静态块整替、任意块前后插入），两层（全局/当前世界）分别读写，
 * 导入导出整份配置。块结构（含默认正文）从模拟器控制口取（需模拟器在跑）；两层文件由编辑器后端直读写、
 * 存盘后模拟器下次组装即热载。本轮不含工具说明覆盖 / 预填充 / order 拖拽（均后端就绪，面板后续补）。
 */

type Layer = 'global' | 'world';
type BlockField = 'override' | 'before' | 'after';

const LAYERS: [Layer, string][] = [
  ['global', '全局'],
  ['world', '当前世界'],
];

/** value=undefined 删该字段（回落默认/无插入）；给了字符串（含空串）则写入（空串=把该静态块整块清空）。 */
function setBlockField(file: AgentPromptsFile, agentId: string, key: string, field: BlockField, value: string | undefined): AgentPromptsFile {
  const agents = { ...file.agents };
  const agent = { ...(agents[agentId] ?? {}) };
  const blocks = { ...(agent.blocks ?? {}) };
  const b: AgentBlockOverride = { ...(blocks[key] ?? {}) };
  if (value === undefined) delete b[field];
  else b[field] = value;
  if (Object.keys(b).length) blocks[key] = b;
  else delete blocks[key];
  if (Object.keys(blocks).length) agent.blocks = blocks;
  else delete agent.blocks;
  if (Object.keys(agent).length) agents[agentId] = agent;
  else delete agents[agentId];
  return { ...file, agents };
}

/** value=undefined 删该工具覆盖（回落默认说明）；否则写入（空串=覆盖成空说明）。 */
function setToolField(file: AgentPromptsFile, agentId: string, name: string, value: string | undefined): AgentPromptsFile {
  const agents = { ...file.agents };
  const agent = { ...(agents[agentId] ?? {}) };
  const tools = { ...(agent.tools ?? {}) };
  const t: AgentToolOverride = { ...(tools[name] ?? {}) };
  if (value === undefined) delete t.description;
  else t.description = value;
  if (Object.keys(t).length) tools[name] = t;
  else delete tools[name];
  if (Object.keys(tools).length) agent.tools = tools;
  else delete agent.tools;
  if (Object.keys(agent).length) agents[agentId] = agent;
  else delete agents[agentId];
  return { ...file, agents };
}

/** 关掉/开启某工具（false=写禁用；true=删旗回落启用）。核心工具由面板锁死、调不到这。 */
function setToolEnabled(file: AgentPromptsFile, agentId: string, name: string, enabled: boolean): AgentPromptsFile {
  const agents = { ...file.agents };
  const agent = { ...(agents[agentId] ?? {}) };
  const tools = { ...(agent.tools ?? {}) };
  const t: AgentToolOverride = { ...(tools[name] ?? {}) };
  if (enabled) delete t.enabled;
  else t.enabled = false;
  if (Object.keys(t).length) tools[name] = t;
  else delete tools[name];
  if (Object.keys(tools).length) agent.tools = tools;
  else delete agent.tools;
  if (Object.keys(agent).length) agents[agentId] = agent;
  else delete agents[agentId];
  return { ...file, agents };
}

export function AgentPromptsPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [schema, setSchema] = useState<AgentPromptSchema | null>(null);
  const [schemaErr, setSchemaErr] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer>('world');
  const [file, setFile] = useState<AgentPromptsFile>({ version: 1, agents: {} });
  const [agentId, setAgentId] = useState<string>('ca');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  // 块结构（模拟器控制口）——一次加载
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await fetch(`${backend}/api/agent-prompts/schema`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (!r.ok) throw new Error(r.status === 503 ? '模拟器未运行' : `backend ${r.status}`);
        const j = (await r.json()) as AgentPromptSchema;
        if (alive) {
          setSchema(j);
          setSchemaErr(null);
        }
      } catch (e) {
        if (alive) setSchemaErr(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [backend]);

  // 某层覆盖文件——切层重载
  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/agent-prompts?layer=${layer}`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const j = (await r.json()) as AgentPromptsFile;
      setFile(j && j.agents ? j : { version: 1, agents: {} });
      setDirty(false);
      setMsg(null);
    } catch (e) {
      setMsg(String(e instanceof Error ? e.message : e));
    }
  }, [backend, layer]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function save(): Promise<void> {
    setSaving(true);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/agent-prompts?layer=${layer}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(file),
      });
      if (!r.ok) throw new Error(`backend ${r.status}`);
      setDirty(false);
      setMsg('已保存，模拟器下次组装生效');
    } catch (e) {
      setMsg(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  function edit(key: string, field: BlockField, value: string | undefined): void {
    setFile((f) => setBlockField(f, agentId, key, field, value));
    setDirty(true);
  }

  function editTool(name: string, value: string | undefined): void {
    setFile((f) => setToolField(f, agentId, name, value));
    setDirty(true);
  }

  function toggleTool(name: string, enabled: boolean): void {
    setFile((f) => setToolEnabled(f, agentId, name, enabled));
    setDirty(true);
  }

  function exportFile(): void {
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agent-prompts.${layer}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importFile(ev: ChangeEvent<HTMLInputElement>): void {
    const f = ev.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as AgentPromptsFile;
        if (!parsed || typeof parsed !== 'object' || !parsed.agents) throw new Error('文件格式不符（缺 agents）');
        setFile({ version: parsed.version ?? 1, agents: parsed.agents });
        setDirty(true);
        setMsg('已导入（未保存，点保存写入当前层）');
      } catch (e) {
        setMsg(`导入失败：${String(e instanceof Error ? e.message : e)}`);
      }
    };
    reader.readAsText(f);
    ev.target.value = '';
  }

  const agentSchema: AgentPromptContextSchema | undefined = useMemo(
    () => schema?.agents.find((a) => a.id === agentId),
    [schema, agentId],
  );
  const agentOv = file.agents[agentId];
  const sysBlocks = agentSchema?.blocks.filter((b) => b.stream === 'system') ?? [];
  const userBlocks = agentSchema?.blocks.filter((b) => b.stream === 'user') ?? [];

  return (
    <div className="h-full flex flex-col text-xs text-(--fg)">
      {/* 顶栏 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) flex-wrap">
        <div className="flex rounded overflow-hidden border border-(--border)">
          {LAYERS.map(([l, label]) => (
            <button
              key={l}
              onClick={() => setLayer(l)}
              className={`px-2 py-0.5 cursor-pointer ${layer === l ? 'bg-(--panel2) text-(--blue)' : 'text-(--dim) hover:bg-(--panel2)'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-(--dim)">编辑层</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={() => importRef.current?.click()} className="px-1.5 py-0.5 rounded border border-(--border) text-(--dim) hover:bg-(--panel2) cursor-pointer">
            <i className="ri-upload-2-line" /> 导入
          </button>
          <button onClick={exportFile} className="px-1.5 py-0.5 rounded border border-(--border) text-(--dim) hover:bg-(--panel2) cursor-pointer">
            <i className="ri-download-2-line" /> 导出
          </button>
          <button
            onClick={() => void save()}
            disabled={saving || !dirty}
            className="px-2 py-0.5 rounded border border-(--blue) text-(--blue) hover:bg-(--panel2) cursor-pointer disabled:opacity-40"
          >
            <i className="ri-save-line" /> {saving ? '保存中…' : dirty ? '保存*' : '已保存'}
          </button>
          <input ref={importRef} type="file" accept="application/json" className="hidden" onChange={importFile} />
        </div>
      </div>

      {/* agent 选择 */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-(--border) flex-wrap">
        {(schema?.agents ?? []).map((a) => (
          <button
            key={a.id}
            onClick={() => setAgentId(a.id)}
            className={`px-2 py-0.5 rounded cursor-pointer ${agentId === a.id ? 'bg-(--panel2) text-(--fg)' : 'text-(--dim) hover:bg-(--panel2)'}`}
          >
            {a.label}
          </button>
        ))}
      </div>

      {msg && <p className="px-3 py-1.5 text-(--dim)">{msg}</p>}
      {schemaErr && <p className="px-3 py-1.5 text-(--pink)">块结构加载失败：{schemaErr}（覆盖仍可编辑，但看不到默认正文；请启动模拟器）</p>}

      <div className="flex-1 overflow-y-auto px-3 py-2">
        {agentSchema?.note && <p className="mb-2 text-(--amber) text-[11px]">{agentSchema.note}</p>}
        {!agentSchema && !schemaErr && <p className="text-(--dim)">加载中…</p>}
        {sysBlocks.length > 0 && <SectionTitle>系统提示词块</SectionTitle>}
        {sysBlocks.map((b) => (
          <BlockRow key={b.key} meta={b} ov={agentOv?.blocks?.[b.key]} onEdit={edit} />
        ))}
        {userBlocks.length > 0 && <SectionTitle>用户消息块</SectionTitle>}
        {userBlocks.map((b) => (
          <BlockRow key={b.key} meta={b} ov={agentOv?.blocks?.[b.key]} onEdit={edit} />
        ))}
        {(agentSchema?.tools.length ?? 0) > 0 && <SectionTitle>工具（关掉即不进该 agent 的工具面；核心工具常开不可关；说明是模型判断调不调的依据）</SectionTitle>}
        {agentSchema?.tools.map((t) => (
          <ToolRow key={t.name} meta={t} ov={agentOv?.tools?.[t.name]} onEdit={editTool} onToggle={toggleTool} />
        ))}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <div className="mt-2 mb-1 text-(--dim) uppercase tracking-wide text-[10px]">{children}</div>;
}

function BlockRow({
  meta,
  ov,
  onEdit,
}: {
  meta: AgentPromptBlockMeta;
  ov: AgentBlockOverride | undefined;
  onEdit: (key: string, field: BlockField, value: string | undefined) => void;
}) {
  const [showDefault, setShowDefault] = useState(false);
  const isStatic = meta.kind === 'static';
  const overridden = ov?.override !== undefined;
  const changed = overridden || !!ov?.before || !!ov?.after;
  return (
    <div className={`mb-2 rounded border ${changed ? 'border-(--blue)' : 'border-(--border)'} p-2`}>
      <div className="flex items-center gap-1.5">
        <span className="font-medium">{meta.label}</span>
        <span className={`px-1 rounded text-[10px] border ${isStatic ? 'border-(--border) text-(--dim)' : 'border-(--amber) text-(--amber)'}`}>
          {isStatic ? '静态' : '动态'}
        </span>
        <span className="text-(--dim) text-[10px]">{meta.key}</span>
        {changed && <span className="px-1 rounded text-[10px] border border-(--blue) text-(--blue)">已修改</span>}
        {isStatic && overridden && (
          <>
            <button onClick={() => onEdit(meta.key, 'override', undefined)} className="text-(--dim) hover:text-(--pink) cursor-pointer text-[10px]">
              <i className="ri-arrow-go-back-line" /> 恢复默认
            </button>
            <button onClick={() => setShowDefault((v) => !v)} className="text-(--dim) hover:text-(--blue) cursor-pointer text-[10px]">
              <i className={showDefault ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 看默认原文
            </button>
          </>
        )}
      </div>
      {showDefault && (
        <pre className="mt-1 p-1.5 rounded bg-(--panel2) text-(--dim) whitespace-pre-wrap break-words text-[11px]">{meta.defaultText || '（默认为空）'}</pre>
      )}
      {isStatic ? (
        // 预填当前提示词正文（无覆盖=内置默认，有覆盖=你的覆盖）；直接改，改动即成覆盖，改回与默认一致即撤销覆盖。
        <Field
          label="提示词正文（直接改，改动即覆盖）"
          placeholder=""
          value={ov?.override ?? meta.defaultText}
          onChange={(v) => onEdit(meta.key, 'override', v === meta.defaultText ? undefined : v)}
        />
      ) : (
        <p className="mt-1 text-(--dim) text-[10px]">动态块——正文由运行时数据组装，不能整块改，只能在前后插入。</p>
      )}
      <Field label="前插入（选填）" placeholder="插在这块之前" value={ov?.before ?? ''} onChange={(v) => onEdit(meta.key, 'before', v.length ? v : undefined)} />
      <Field label="后插入（选填）" placeholder="插在这块之后" value={ov?.after ?? ''} onChange={(v) => onEdit(meta.key, 'after', v.length ? v : undefined)} />
    </div>
  );
}

function ToolRow({
  meta,
  ov,
  onEdit,
  onToggle,
}: {
  meta: AgentPromptToolMeta;
  ov: AgentToolOverride | undefined;
  onEdit: (name: string, value: string | undefined) => void;
  onToggle: (name: string, enabled: boolean) => void;
}) {
  const [showDefault, setShowDefault] = useState(false);
  const overridden = ov?.description !== undefined;
  const core = meta.core === true;
  const disabled = ov?.enabled === false; // 核心工具解析层强制常开，这里也不会为 true
  return (
    <div className={`mb-2 rounded border ${disabled ? 'border-(--border) opacity-60' : overridden ? 'border-(--blue)' : 'border-(--border)'} p-2`}>
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-1 cursor-pointer" title={core ? '核心工具·常开不可关' : disabled ? '已关闭——点击开启' : '点击关掉（不进该 agent 的工具面）'}>
          <input
            type="checkbox"
            checked={!disabled}
            disabled={core}
            onChange={(e) => onToggle(meta.name, e.target.checked)}
            className="cursor-pointer disabled:cursor-not-allowed"
          />
          <span className={`font-medium ${disabled ? 'line-through text-(--dim)' : ''}`}>{meta.name}</span>
        </label>
        {core ? (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)"><i className="ri-lock-line" /> 核心·常开</span>
        ) : disabled ? (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">已关闭</span>
        ) : (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">工具说明</span>
        )}
        {overridden && !disabled && <span className="px-1 rounded text-[10px] border border-(--blue) text-(--blue)">已修改</span>}
        {overridden && (
          <>
            <button onClick={() => onEdit(meta.name, undefined)} className="text-(--dim) hover:text-(--pink) cursor-pointer text-[10px]">
              <i className="ri-arrow-go-back-line" /> 恢复默认
            </button>
            <button onClick={() => setShowDefault((v) => !v)} className="text-(--dim) hover:text-(--blue) cursor-pointer text-[10px]">
              <i className={showDefault ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 看默认说明
            </button>
          </>
        )}
      </div>
      {!disabled && showDefault && (
        <pre className="mt-1 p-1.5 rounded bg-(--panel2) text-(--dim) whitespace-pre-wrap wrap-break-word text-[11px]">{meta.description}</pre>
      )}
      {!disabled && (
        <Field
          label="工具说明（直接改，改动即覆盖；参数 schema 不可改）"
          placeholder=""
          value={ov?.description ?? meta.description}
          onChange={(v) => onEdit(meta.name, v === meta.description ? undefined : v)}
        />
      )}
    </div>
  );
}

function Field({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="mt-1 flex flex-col gap-0.5">
      <span className="text-(--dim) text-[10px]">{label}</span>
      <textarea
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        rows={value ? Math.min(8, value.split('\n').length + 1) : 1}
        className="w-full resize-y rounded border border-(--border) bg-(--panel) px-1.5 py-1 text-(--fg) focus:border-(--blue) outline-none"
      />
    </label>
  );
}
