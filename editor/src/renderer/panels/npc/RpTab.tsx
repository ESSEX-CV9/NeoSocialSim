import { useEffect, useMemo, useState, type ReactNode } from 'react';
import yaml from 'js-yaml';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import { api } from './ui.js';
import { btn, btnPrimary, input } from '../../ui.js';

/**
 * 人设RP 页：编辑该 NPC 的人设与示例帖（喂 LLM 演她的主料）。结构化 YAML——字段分明、模型好读。
 * - 变量(宏) {{key}}：自动 {{charname}}=昵称 / {{handle}}=账号名 + 作者自定义表；正文引用，改一处全联动。
 * - 两栏：「人设」character.yaml ｜「示例帖」fewshot.yaml；左 YAML 语法高亮编辑、右渲染成干净卡片（宏已展开）。
 * 文件只含角色内容、零元注释（作者说明都在本界面的提示里，不进 yaml）。存盘即热生效。
 */

type DocKey = 'character' | 'fewshot';

// 扮演指导（非百科）：写她是什么脾气、怎么说话、遇到什么会怎么做。字段是建议、可自由增删改。
const CHAR_TEMPLATE = `人格特质:
  - 用几个形容词/短句概括她是个什么样的人
真实内核: |
  她真实的样子、动机、压力；公众面 vs 私下的反差。
公众面（营业时怎么表现）: |
  对外/对粉丝时怎么表现。
私下（非营业时）: |
  没在营业时的状态。
说话方式: |
  自称、口吻、emoji / tag 习惯、长度偏好。
行为习惯:
  - 她常做的具体行为
情境反应:
  - 情境: 遇到什么
    反应: 她会怎么做/怎么说
会发什么:
  - 她会发的内容体裁
配图与搜图: |
  发图怎么搜才形象统一。
关系: []
`;

// genre=体裁（帖子/回复/引用/私信，例帖按本次任务体裁选取）；ctx=场景说明。
const FEWSHOT_TEMPLATE = `- genre: 帖子
  ctx: 出片预告
  examples:
    - 第一条范例…
    - 第二条范例…
- genre: 帖子
  ctx: 日常碎碎念
  examples:
    - …
- genre: 回复
  ctx: 回复粉丝
  examples:
    - …
`;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function highlightYaml(code: string): string {
  const grammar = Prism.languages.yaml;
  if (!grammar) return escapeHtml(code);
  try {
    return Prism.highlight(code, grammar, 'yaml');
  } catch {
    return escapeHtml(code);
  }
}

export function RpTab({ handle }: { handle: string }) {
  const [displayName, setDisplayName] = useState('');
  const [entries, setEntries] = useState<{ k: string; v: string }[]>([]);
  const [savedEntries, setSavedEntries] = useState('[]');
  const [doc, setDoc] = useState<DocKey>('character');
  const [loaded, setLoaded] = useState<Record<DocKey, string>>({ character: '', fewshot: '' });
  const [draft, setDraft] = useState<Record<DocKey, string>>({ character: '', fewshot: '' });
  const [showPreview, setShowPreview] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setMsg(null);
    void (async () => {
      try {
        const u = (await (await api(`/api/users/${encodeURIComponent(handle)}`, 'GET')).json().catch(() => ({}))) as {
          user?: { displayName?: string };
        };
        const mac = (await (await api(`/api/npc-macros/${encodeURIComponent(handle)}`, 'GET')).json().catch(() => ({}))) as {
          macros?: Record<string, string>;
        };
        const ch = (await (await api(`/api/npc-doc/${encodeURIComponent(handle)}/character`, 'GET')).json().catch(() => ({}))) as {
          content?: string;
        };
        const fs = (await (await api(`/api/npc-doc/${encodeURIComponent(handle)}/fewshot`, 'GET')).json().catch(() => ({}))) as {
          content?: string;
        };
        if (!alive) return;
        setDisplayName(u.user?.displayName ?? '');
        const es = Object.entries(mac.macros ?? {}).map(([k, v]) => ({ k, v }));
        setEntries(es);
        setSavedEntries(JSON.stringify(es));
        setLoaded({ character: ch.content ?? '', fewshot: fs.content ?? '' });
        setDraft({ character: ch.content ?? '', fewshot: fs.content ?? '' });
      } catch {
        if (alive) setMsg('读取失败');
      }
    })();
    return () => {
      alive = false;
    };
  }, [handle]);

  const allMacros = useMemo(() => {
    const m: Record<string, string> = { charname: displayName, handle };
    for (const e of entries) if (e.k.trim()) m[e.k.trim()] = e.v;
    return m;
  }, [displayName, handle, entries]);

  function expand(text: string): string {
    return text.replace(/\{\{([^}]+)\}\}/g, (whole, k: string) => allMacros[k.trim()] ?? whole);
  }

  const cur = draft[doc];
  const dirty = cur !== loaded[doc];
  const macrosDirty = JSON.stringify(entries) !== savedEntries;

  const parsed = useMemo(() => {
    try {
      return { value: yaml.load(cur || (doc === 'character' ? '{}' : '[]')), error: null as string | null };
    } catch (e) {
      return { value: null, error: (e as Error).message };
    }
  }, [cur, doc]);

  async function saveDoc(): Promise<void> {
    if (parsed.error) {
      setMsg(`YAML 有错，先修：${parsed.error}`);
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await api(`/api/npc-doc/${encodeURIComponent(handle)}/${doc}`, 'PUT', { content: cur });
      if (!res.ok) {
        setMsg(`保存失败：${res.status}`);
        return;
      }
      setLoaded((l) => ({ ...l, [doc]: cur }));
      setMsg('已保存');
    } finally {
      setBusy(false);
    }
  }

  async function saveMacros(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const macros: Record<string, string> = {};
      for (const e of entries) if (e.k.trim()) macros[e.k.trim()] = e.v;
      const res = await api(`/api/npc-macros/${encodeURIComponent(handle)}`, 'PUT', { macros });
      if (!res.ok) {
        setMsg(`保存变量失败：${res.status}`);
        return;
      }
      setSavedEntries(JSON.stringify(entries));
      setMsg('已保存变量');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 变量(宏)表 */}
      <details className="border-b border-(--border) shrink-0">
        <summary className="px-3 py-1.5 text-xs text-(--dim) cursor-pointer select-none">
          变量 / 宏（正文里写 {'{{key}}'}，喂 LLM 时替换）{macrosDirty && <span className="text-(--amber)"> ●</span>}
        </summary>
        <div className="px-3 pb-2 space-y-1">
          <p className="text-(--dim) text-[11px]">
            自动可用：<code>{'{{charname}}'}</code>={displayName || '昵称'}、<code>{'{{handle}}'}</code>={handle}。下面加自定义：
          </p>
          {entries.map((e, i) => (
            <div key={i} className="flex items-center gap-1">
              <span className="text-(--dim) text-xs">{'{{'}</span>
              <input
                className={`${input} w-32`}
                placeholder="名字"
                value={e.k}
                onChange={(ev) => setEntries(entries.map((x, j) => (j === i ? { ...x, k: ev.target.value } : x)))}
              />
              <span className="text-(--dim) text-xs">{'}}'} =</span>
              <input
                className={`${input} flex-1`}
                placeholder="值"
                value={e.v}
                onChange={(ev) => setEntries(entries.map((x, j) => (j === i ? { ...x, v: ev.target.value } : x)))}
              />
              <button className={btn} onClick={() => setEntries(entries.filter((_, j) => j !== i))}>
                <i className="ri-close-line" />
              </button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <button className={btn} onClick={() => setEntries([...entries, { k: '', v: '' }])}>
              <i className="ri-add-line" /> 加变量
            </button>
            <button className={btnPrimary} disabled={busy || !macrosDirty} onClick={() => void saveMacros()}>
              <i className="ri-save-line" /> 保存变量
            </button>
          </div>
        </div>
      </details>

      {/* 文档切换 + 工具条 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) shrink-0">
        <div className="flex rounded-lg overflow-hidden border border-(--border)">
          {(['character', 'fewshot'] as const).map((d) => (
            <button
              key={d}
              className={`px-3 py-1 text-xs cursor-pointer ${doc === d ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
              onClick={() => setDoc(d)}
            >
              {d === 'character' ? '人设' : '示例帖'}
              {draft[d] !== loaded[d] && <span className="text-(--amber)"> ●</span>}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button className={btn} onClick={() => setShowPreview((v) => !v)}>
            <i className="ri-layout-right-line" /> {showPreview ? '隐藏预览' : '显示预览'}
          </button>
          {!cur.trim() && (
            <button
              className={btn}
              onClick={() => setDraft((dft) => ({ ...dft, [doc]: doc === 'character' ? CHAR_TEMPLATE : FEWSHOT_TEMPLATE }))}
            >
              <i className="ri-file-add-line" /> 插入模板
            </button>
          )}
          <button className={btnPrimary} onClick={() => void saveDoc()} disabled={!dirty || busy || !!parsed.error}>
            <i className="ri-save-line" /> 保存
          </button>
        </div>
      </div>
      {(msg || parsed.error) && (
        <div className={`px-3 py-1 text-[11px] ${parsed.error ? 'text-(--pink)' : 'text-(--dim)'}`}>
          {parsed.error ? `YAML 格式错误：${parsed.error}` : msg}
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {/* 左：YAML 语法高亮编辑 */}
        <div className={`${showPreview ? 'w-1/2 border-r border-(--border)' : 'w-full'} h-full overflow-auto min-h-0 bg-(--chip)`}>
          <Editor
            value={cur}
            onValueChange={(code) => setDraft((dft) => ({ ...dft, [doc]: code }))}
            highlight={highlightYaml}
            padding={12}
            textareaClassName="yaml-ta"
            className="yaml-code"
            style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, lineHeight: 1.6, minHeight: '100%' }}
          />
        </div>
        {/* 右：渲染卡片预览（宏已展开） */}
        {showPreview && (
          <div className="w-1/2 h-full overflow-y-auto p-3 min-h-0 text-sm text-(--text)">
            {parsed.error ? (
              <p className="text-(--pink) text-xs">YAML 解析失败，预览不可用。</p>
            ) : doc === 'character' ? (
              <CharacterCard data={parsed.value} expand={expand} />
            ) : (
              <FewshotCard data={parsed.value} expand={expand} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Prose({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap leading-relaxed text-(--text)">{text}</p>;
}

function renderLeaf(v: unknown, expand: (s: string) => string): ReactNode {
  if (v == null) return <span className="text-(--dim)">—</span>;
  if (typeof v === 'string') return <Prose text={expand(v)} />;
  if (Array.isArray(v)) {
    if (!v.length) return <span className="text-(--dim)">（空）</span>;
    return (
      <ul className="list-disc pl-5 space-y-0.5">
        {v.map((it, i) => (
          <li key={i}>{renderLeaf(it, expand)}</li>
        ))}
      </ul>
    );
  }
  if (typeof v === 'object') {
    return (
      <div className="pl-2 space-y-0.5">
        {Object.entries(v as Record<string, unknown>).map(([k, val]) => (
          <div key={k}>
            <span className="text-(--dim) text-xs">{k}：</span> {renderLeaf(val, expand)}
          </div>
        ))}
      </div>
    );
  }
  return <span>{String(v)}</span>;
}

function CharacterCard({ data, expand }: { data: unknown; expand: (s: string) => string }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return <p className="text-(--dim) text-xs">（顶层应是字段对象，结构可参考「插入模板」）</p>;
  }
  const entries = Object.entries(data as Record<string, unknown>);
  if (!entries.length) return <p className="text-(--dim) text-xs">（空，点「插入模板」起步）</p>;
  return (
    <div className="space-y-3">
      {entries.map(([k, v]) => (
        <div key={k}>
          <div className="text-(--blue) text-xs font-semibold mb-0.5">{k}</div>
          {renderLeaf(v, expand)}
        </div>
      ))}
    </div>
  );
}

function FewshotCard({ data, expand }: { data: unknown; expand: (s: string) => string }) {
  if (!Array.isArray(data)) {
    return <p className="text-(--dim) text-xs">（顶层应是列表，每项 genre + examples）</p>;
  }
  if (!data.length) return <p className="text-(--dim) text-xs">（空，点「插入模板」起步）</p>;
  return (
    <div className="space-y-3">
      {data.map((item, i) => {
        const obj = (item ?? {}) as { genre?: unknown; examples?: unknown };
        const genre = typeof obj.genre === 'string' ? obj.genre : `#${i + 1}`;
        const examples = Array.isArray(obj.examples) ? obj.examples : [];
        return (
          <div key={i}>
            <div className="text-(--blue) text-xs font-semibold mb-0.5">{genre}</div>
            {examples.length ? (
              <ul className="space-y-1">
                {examples.map((ex, j) => (
                  <li key={j} className="bg-(--chip) rounded px-2 py-1 text-[13px] whitespace-pre-wrap">
                    {expand(String(ex))}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-(--dim) text-xs">（无示例）</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
