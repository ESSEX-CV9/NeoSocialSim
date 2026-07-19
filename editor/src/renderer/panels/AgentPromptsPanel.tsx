import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Button, Card, Checkbox, Field, Segmented, useI18n } from '@socialsim/ui';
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
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；覆盖读写逻辑复用。
 */

type Layer = 'global' | 'world';
type BlockField = 'override' | 'before' | 'after';

const LAYER_IDS: Layer[] = ['global', 'world'];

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
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [schema, setSchema] = useState<AgentPromptSchema | null>(null);
  const [schemaErr, setSchemaErr] = useState<string | null>(null);
  const [layer, setLayer] = useState<Layer>('world');
  // 切层会丢弃当前层未保存的改动，故 dirty 时先挡一道确认（no-native-dialogs：内联确认条，非 window.confirm）。
  const [pendingLayer, setPendingLayer] = useState<Layer | null>(null);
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
        if (!r.ok) throw new Error(r.status === 503 ? t('agentprompts.err.simDown') : `backend ${r.status}`);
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
      setMsg(t('agentprompts.msg.saved'));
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
        if (!parsed || typeof parsed !== 'object' || !parsed.agents) throw new Error(t('agentprompts.import.badFormat'));
        setFile({ version: parsed.version ?? 1, agents: parsed.agents });
        setDirty(true);
        setMsg(t('agentprompts.import.done'));
      } catch (e) {
        setMsg(t('agentprompts.import.fail', { e: String(e instanceof Error ? e.message : e) }));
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
    <div className="h-full flex flex-col text-xs text-(--text)">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <Segmented
          value={layer}
          onChange={(next: Layer) => { if (next !== layer && dirty) setPendingLayer(next); else setLayer(next); }}
          options={LAYER_IDS.map((l) => ({ value: l, label: t(`agentprompts.layer.${l}`) }))}
        />
        <span className="text-(--text-dim)">{t('agentprompts.editLayer')}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button size="sm" icon="ri-upload-2-line" onClick={() => importRef.current?.click()}>
            {t('agentprompts.import')}
          </Button>
          <Button size="sm" icon="ri-download-2-line" onClick={exportFile}>
            {t('agentprompts.export')}
          </Button>
          <Button
            variant={dirty ? 'primary' : 'ghost'}
            size="sm"
            icon="ri-save-line"
            onClick={() => void save()}
            disabled={saving || !dirty}
          >
            {saving ? t('agentprompts.btn.saving') : dirty ? t('agentprompts.btn.dirty') : t('agentprompts.btn.saved')}
          </Button>
          <input ref={importRef} type="file" accept="application/json" className="hidden" onChange={importFile} />
        </div>
      </div>

      {/* 切层丢弃确认条（有未保存改动时） */}
      {pendingLayer && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-(--border) bg-(--warn)/10 text-(--text)">
          <span className="text-(--warn)">{t('agentprompts.switchDiscard.warn')}</span>
          <Button size="sm" variant="primary" className="ml-auto" onClick={() => { const next = pendingLayer; setPendingLayer(null); setLayer(next); }}>
            {t('agentprompts.switchDiscard.confirm')}
          </Button>
          <Button size="sm" onClick={() => setPendingLayer(null)}>{t('bridge.cancel')}</Button>
        </div>
      )}

      {/* agent 选择 */}
      {(schema?.agents.length ?? 0) > 0 && (
        <div className="flex items-center px-3 py-1.5 border-b border-(--border) bg-(--glass-2) backdrop-blur-md flex-wrap">
          <Segmented
            value={agentId}
            onChange={setAgentId}
            options={(schema?.agents ?? []).map((a) => ({ value: a.id, label: a.label }))}
          />
        </div>
      )}

      {msg && <p className="px-3 py-1.5 text-(--text-dim)">{msg}</p>}
      {schemaErr && <p className="px-3 py-1.5 text-(--crit)">{t('agentprompts.schemaErr', { e: schemaErr })}</p>}

      <div className="flex-1 overflow-y-auto px-3 py-2">
        {agentSchema?.note && <p className="mb-2 text-(--warn) text-[11px]">{agentSchema.note}</p>}
        {!agentSchema && !schemaErr && <p className="text-(--text-dim)">{t('agentprompts.loading')}</p>}
        {sysBlocks.length > 0 && <SectionTitle>{t('agentprompts.section.system')}</SectionTitle>}
        {sysBlocks.map((b) => (
          <BlockRow key={b.key} meta={b} ov={agentOv?.blocks?.[b.key]} onEdit={edit} />
        ))}
        {userBlocks.length > 0 && <SectionTitle>{t('agentprompts.section.user')}</SectionTitle>}
        {userBlocks.map((b) => (
          <BlockRow key={b.key} meta={b} ov={agentOv?.blocks?.[b.key]} onEdit={edit} />
        ))}
        {(agentSchema?.tools.length ?? 0) > 0 && <SectionTitle>{t('agentprompts.section.tools')}</SectionTitle>}
        {agentSchema?.tools.map((tool) => (
          <ToolRow key={tool.name} meta={tool} ov={agentOv?.tools?.[tool.name]} onEdit={editTool} onToggle={toggleTool} />
        ))}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="mt-2 mb-1 text-(--text-dim) uppercase tracking-wide text-[10px]">{children}</div>;
}

function ChangedBadge() {
  const { t } = useI18n();
  return (
    <span className="px-1 rounded text-[10px] border border-(--accent) text-(--accent)">{t('agentprompts.changed')}</span>
  );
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
  const { t } = useI18n();
  const [showDefault, setShowDefault] = useState(false);
  const isStatic = meta.kind === 'static';
  const overridden = ov?.override !== undefined;
  const changed = overridden || !!ov?.before || !!ov?.after;
  return (
    <div
      className="mb-2 rounded-[10px] bg-(--surface) border p-2 transition-colors"
      style={changed ? { borderColor: 'var(--accent)' } : { borderColor: 'var(--border)' }}
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="font-medium">{meta.label}</span>
        <span
          className="px-1 rounded text-[10px] border"
          style={isStatic ? { borderColor: 'var(--border)', color: 'var(--text-dim)' } : { borderColor: 'var(--warn)', color: 'var(--warn)' }}
        >
          {isStatic ? t('agentprompts.block.static') : t('agentprompts.block.dynamic')}
        </span>
        <span className="text-(--text-dim) text-[10px]">{meta.key}</span>
        {changed && <ChangedBadge />}
        {isStatic && overridden && (
          <>
            <button onClick={() => onEdit(meta.key, 'override', undefined)} className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-[10px] transition-colors">
              <i className="ri-arrow-go-back-line" /> {t('agentprompts.restoreDefault')}
            </button>
            <button onClick={() => setShowDefault((v) => !v)} className="text-(--text-dim) hover:text-(--accent) cursor-pointer text-[10px] transition-colors">
              <i className={showDefault ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('agentprompts.viewDefault')}
            </button>
          </>
        )}
      </div>
      {showDefault && (
        <pre className="mt-1 p-1.5 rounded bg-(--card) text-(--text-dim) whitespace-pre-wrap wrap-break-word text-[11px]">{meta.defaultText || t('agentprompts.emptyDefault')}</pre>
      )}
      {isStatic ? (
        // 预填当前提示词正文（无覆盖=内置默认，有覆盖=你的覆盖）；直接改，改动即成覆盖，改回与默认一致即撤销覆盖。
        <PromptField
          label={t('agentprompts.field.body')}
          placeholder=""
          value={ov?.override ?? meta.defaultText}
          onChange={(v) => onEdit(meta.key, 'override', v === meta.defaultText ? undefined : v)}
        />
      ) : (
        <p className="mt-1 text-(--text-dim) text-[10px]">{t('agentprompts.block.dynamicNote')}</p>
      )}
      <PromptField label={t('agentprompts.field.before')} placeholder={t('agentprompts.field.before.ph')} value={ov?.before ?? ''} onChange={(v) => onEdit(meta.key, 'before', v.length ? v : undefined)} />
      <PromptField label={t('agentprompts.field.after')} placeholder={t('agentprompts.field.after.ph')} value={ov?.after ?? ''} onChange={(v) => onEdit(meta.key, 'after', v.length ? v : undefined)} />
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
  const { t } = useI18n();
  const [showDefault, setShowDefault] = useState(false);
  const overridden = ov?.description !== undefined;
  const core = meta.core === true;
  const disabled = ov?.enabled === false; // 核心工具解析层强制常开，这里也不会为 true
  return (
    <div
      className={`mb-2 rounded-[10px] bg-(--surface) border p-2 transition-colors ${disabled ? 'opacity-60' : ''}`}
      style={{ borderColor: overridden && !disabled ? 'var(--accent)' : 'var(--border)' }}
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        <Checkbox
          checked={!disabled}
          disabled={core}
          onChange={(checked) => onToggle(meta.name, checked)}
          title={core ? t('agentprompts.tool.title.core') : disabled ? t('agentprompts.tool.title.disabled') : t('agentprompts.tool.title.off')}
        >
          <span className={`font-medium ${disabled ? 'line-through text-(--text-dim)' : ''}`}>{meta.name}</span>
        </Checkbox>
        {core ? (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--text-dim)"><i className="ri-lock-line" /> {t('agentprompts.tool.core')}</span>
        ) : disabled ? (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--text-dim)">{t('agentprompts.tool.disabled')}</span>
        ) : (
          <span className="px-1 rounded text-[10px] border border-(--border) text-(--text-dim)">{t('agentprompts.tool.descBadge')}</span>
        )}
        {overridden && !disabled && <ChangedBadge />}
        {overridden && (
          <>
            <button onClick={() => onEdit(meta.name, undefined)} className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-[10px] transition-colors">
              <i className="ri-arrow-go-back-line" /> {t('agentprompts.restoreDefault')}
            </button>
            <button onClick={() => setShowDefault((v) => !v)} className="text-(--text-dim) hover:text-(--accent) cursor-pointer text-[10px] transition-colors">
              <i className={showDefault ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('agentprompts.viewDefaultDesc')}
            </button>
          </>
        )}
      </div>
      {!disabled && showDefault && (
        <pre className="mt-1 p-1.5 rounded bg-(--card) text-(--text-dim) whitespace-pre-wrap wrap-break-word text-[11px]">{meta.description}</pre>
      )}
      {!disabled && (
        <PromptField
          label={t('agentprompts.field.toolDesc')}
          placeholder=""
          value={ov?.description ?? meta.description}
          onChange={(v) => onEdit(meta.name, v === meta.description ? undefined : v)}
        />
      )}
    </div>
  );
}

function PromptField({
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
    <div className="mt-1">
      <Field label={label}>
        <textarea
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          rows={value ? Math.min(8, value.split('\n').length + 1) : 1}
          className="ui-input w-full resize-y"
        />
      </Field>
    </div>
  );
}
