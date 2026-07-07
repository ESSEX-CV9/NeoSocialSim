import { useEffect, useMemo, useState, type ReactNode } from 'react';
import yaml from 'js-yaml';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import type { BandExampleGenre, NpcFewshotRow } from '@socialsim/shared';
import { api } from './ui.js';
import { btn, btnPrimary, input } from '../../ui.js';

/**
 * 人设RP 页：编辑该 NPC 的人设与例帖库（喂 LLM 演她的主料）。
 * - 变量(宏) {{key}}：自动 {{charname}}=昵称 / {{handle}}=账号名 + 作者自定义表；正文引用，改一处全联动。
 * - 「人设」character.yaml：左 YAML 语法高亮编辑、右渲染成干净卡片（宏已展开）。
 * - 「例帖库」：列表编辑器（体裁组页签 → 场景行 → 例子列表），作者不再手写 YAML；
 *   存盘序列化写 fewshot.json（旧 fewshot.yaml 读入即迁移），全量进 RP 提示词（设计 m5-agent-prompt-defaults §3）。
 * 文件只含角色内容、零元注释（作者说明都在本界面的提示里，不进文件）。存盘即热生效。
 */

type DocKey = 'character' | 'fewshot';

const GENRES: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];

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
  const [loaded, setLoaded] = useState('');
  const [draft, setDraft] = useState('');
  const [rows, setRows] = useState<NpcFewshotRow[]>([]);
  const [savedRows, setSavedRows] = useState('[]');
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
        const fs = (await (await api(`/api/npc-fewshot/${encodeURIComponent(handle)}`, 'GET')).json().catch(() => ({}))) as {
          rows?: NpcFewshotRow[];
        };
        if (!alive) return;
        setDisplayName(u.user?.displayName ?? '');
        const es = Object.entries(mac.macros ?? {}).map(([k, v]) => ({ k, v }));
        setEntries(es);
        setSavedEntries(JSON.stringify(es));
        setLoaded(ch.content ?? '');
        setDraft(ch.content ?? '');
        const rs = Array.isArray(fs.rows) ? fs.rows : [];
        setRows(rs);
        setSavedRows(JSON.stringify(rs));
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

  const cur = draft;
  const charDirty = cur !== loaded;
  const rowsDirty = JSON.stringify(rows) !== savedRows;
  const dirty = doc === 'character' ? charDirty : rowsDirty;
  const macrosDirty = JSON.stringify(entries) !== savedEntries;

  const parsed = useMemo(() => {
    try {
      return { value: yaml.load(cur || '{}'), error: null as string | null };
    } catch (e) {
      return { value: null, error: (e as Error).message };
    }
  }, [cur]);

  async function saveDoc(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      if (doc === 'character') {
        if (parsed.error) {
          setMsg(`YAML 有错，先修：${parsed.error}`);
          return;
        }
        const res = await api(`/api/npc-doc/${encodeURIComponent(handle)}/character`, 'PUT', { content: cur });
        if (!res.ok) {
          setMsg(`保存失败：${res.status}`);
          return;
        }
        setLoaded(cur);
      } else {
        const res = await api(`/api/npc-fewshot/${encodeURIComponent(handle)}`, 'PUT', { rows });
        if (!res.ok) {
          setMsg(`保存失败：${res.status}`);
          return;
        }
        setSavedRows(JSON.stringify(rows));
      }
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
              {d === 'character' ? '人设' : '例帖库'}
              {(d === 'character' ? charDirty : rowsDirty) && <span className="text-(--amber)"> ●</span>}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1">
          {doc === 'character' && (
            <button className={btn} onClick={() => setShowPreview((v) => !v)}>
              <i className="ri-layout-right-line" /> {showPreview ? '隐藏预览' : '显示预览'}
            </button>
          )}
          {doc === 'character' && !cur.trim() && (
            <button className={btn} onClick={() => setDraft(CHAR_TEMPLATE)}>
              <i className="ri-file-add-line" /> 插入模板
            </button>
          )}
          <button className={btnPrimary} onClick={() => void saveDoc()} disabled={!dirty || busy || (doc === 'character' && !!parsed.error)}>
            <i className="ri-save-line" /> 保存
          </button>
        </div>
      </div>
      {(msg || (doc === 'character' && parsed.error)) && (
        <div className={`px-3 py-1 text-[11px] ${doc === 'character' && parsed.error ? 'text-(--pink)' : 'text-(--dim)'}`}>
          {doc === 'character' && parsed.error ? `YAML 格式错误：${parsed.error}` : msg}
        </div>
      )}

      {doc === 'character' ? (
        <div className="flex-1 flex min-h-0">
          {/* 左：YAML 语法高亮编辑 */}
          <div className={`${showPreview ? 'w-1/2 border-r border-(--border)' : 'w-full'} h-full overflow-auto min-h-0 bg-(--chip)`}>
            <Editor
              value={cur}
              onValueChange={(code) => setDraft(code)}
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
              ) : (
                <CharacterCard data={parsed.value} expand={expand} />
              )}
            </div>
          )}
        </div>
      ) : (
        <FewshotEditor rows={rows} onChange={setRows} expand={expand} />
      )}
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

/**
 * 例帖库列表编辑器：体裁组页签（带条数）→ 场景行（场景名 + 例子列表 + 行上移/下移/删除）→ 例子逐条编辑。
 * 全量进 RP 提示词、本次体裁组在前——作者在这里看到的结构与模型收到的结构一一对应。
 */
function FewshotEditor({
  rows,
  onChange,
  expand,
}: {
  rows: NpcFewshotRow[];
  onChange: (rows: NpcFewshotRow[]) => void;
  expand: (s: string) => string;
}) {
  const [genre, setGenre] = useState<BandExampleGenre>('帖子');
  const countOf = (g: BandExampleGenre): number => rows.filter((r) => r.genre === g).reduce((n, r) => n + r.examples.length, 0);
  const visible = rows.map((r, i) => ({ r, i })).filter((x) => x.r.genre === genre);

  function patchRow(i: number, patch: Partial<NpcFewshotRow>): void {
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }
  function setLanguage(i: number, v: string): void {
    onChange(rows.map((r, j) => {
      if (j !== i) return r;
      const { language: _drop, ...rest } = r;
      return v.trim() ? { ...rest, language: v.trim() } : rest;
    }));
  }
  function moveRow(i: number, dir: -1 | 1): void {
    const pos = visible.findIndex((x) => x.i === i);
    const tgt = visible[pos + dir];
    if (!tgt) return;
    const next = [...rows];
    [next[i], next[tgt.i]] = [next[tgt.i]!, next[i]!];
    onChange(next);
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-(--border) shrink-0">
        {GENRES.map((g) => (
          <button
            key={g}
            onClick={() => setGenre(g)}
            className={`px-2 py-0.5 rounded text-xs cursor-pointer ${genre === g ? 'bg-(--panel2) text-(--text)' : 'text-(--dim) hover:bg-(--panel2)'}`}
          >
            {g}
            <span className="text-[10px] text-(--dim)"> {countOf(g)}</span>
          </button>
        ))}
        <span className="ml-auto text-[11px] text-(--dim)">例帖全量喂给模型；写不同场景下她实际会发的原声。</span>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2 min-h-0">
        {!visible.length && <p className="text-(--dim) text-xs">这个体裁还没有例帖——加一行，填场景和例子。</p>}
        {visible.map(({ r, i }, pos) => (
          <div key={i} className="rounded border border-(--border) p-2">
            <div className="flex items-center gap-1.5">
              <span className="text-(--dim) text-[11px] shrink-0">场景</span>
              <input
                className={`${input} flex-1`}
                placeholder="如：出片预告 / 回复粉丝"
                value={r.scene ?? ''}
                onChange={(ev) => patchRow(i, { scene: ev.target.value })}
              />
              <span className="text-(--dim) text-[11px] shrink-0">语言</span>
              <input
                className={`${input} w-16`}
                placeholder="默认"
                value={r.language ?? ''}
                onChange={(ev) => setLanguage(i, ev.target.value)}
              />
              <button className={btn} disabled={pos === 0} onClick={() => moveRow(i, -1)} title="上移">
                <i className="ri-arrow-up-s-line" />
              </button>
              <button className={btn} disabled={pos === visible.length - 1} onClick={() => moveRow(i, 1)} title="下移">
                <i className="ri-arrow-down-s-line" />
              </button>
              <button className={btn} onClick={() => onChange(rows.filter((_, j) => j !== i))} title="删除整行">
                <i className="ri-delete-bin-line" />
              </button>
            </div>
            <div className="mt-1.5 space-y-1">
              {r.examples.map((ex, j) => (
                <div key={j} className="flex items-start gap-1">
                  <textarea
                    className={`${input} flex-1 resize-y`}
                    rows={Math.min(6, ex.split('\n').length + 1)}
                    value={ex}
                    onChange={(ev) => patchRow(i, { examples: r.examples.map((x, k) => (k === j ? ev.target.value : x)) })}
                  />
                  <button className={btn} onClick={() => patchRow(i, { examples: r.examples.filter((_, k) => k !== j) })} title="删除这条">
                    <i className="ri-close-line" />
                  </button>
                </div>
              ))}
              {r.examples.some((ex) => ex.includes('{{')) && (
                <p className="text-[11px] text-(--dim) whitespace-pre-wrap">宏展开后：{r.examples.filter((ex) => ex.includes('{{')).map((ex) => expand(ex)).join(' ｜ ')}</p>
              )}
              <button className={btn} onClick={() => patchRow(i, { examples: [...r.examples, ''] })}>
                <i className="ri-add-line" /> 加例子
              </button>
            </div>
          </div>
        ))}
        <button className={btn} onClick={() => onChange([...rows, { genre, scene: '', examples: [''] }])}>
          <i className="ri-add-line" /> 加一行（{genre}）
        </button>
      </div>
    </div>
  );
}
