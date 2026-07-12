import { useEffect, useMemo, useState, type ReactNode } from 'react';
import yaml from 'js-yaml';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import type { BandExampleGenre, NpcFewshotRow } from '@socialsim/shared';
import { Button, Segmented, useI18n } from '@socialsim/ui';
import { api } from './ui.js';

/**
 * 人设RP 页：编辑该 NPC 的人设与例帖库（喂 LLM 演她的主料）。
 * - 变量(宏) {{key}}：自动 {{charname}}=昵称 / {{handle}}=账号名 + 作者自定义表；正文引用，改一处全联动。
 * - 「人设」character.yaml：左 YAML 语法高亮编辑、右渲染成干净卡片（宏已展开）。
 * - 「例帖库」：列表编辑器（体裁组页签 → 场景行 → 例子列表），作者不再手写 YAML；
 *   存盘序列化写 fewshot.json（旧 fewshot.yaml 读入即迁移），全量进 RP 提示词（设计 m5-agent-prompt-defaults §3）。
 * 文件只含角色内容、零元注释（作者说明都在本界面的提示里，不进文件）。存盘即热生效。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；YAML/宏/例帖/存盘逻辑复用。
 */

type DocKey = 'character' | 'fewshot';

const GENRES: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];

// 体裁 → i18n 键片段（GENRES 值是数据标识，界面展示走 i18n）。
const GENRE_KEY: Record<BandExampleGenre, string> = { 帖子: 'post', 回复: 'reply', 引用: 'quote', 私信: 'dm' };

// 扮演指导（非百科）：写她是什么脾气、怎么说话、遇到什么会怎么做。字段是建议、可自由增删改。
// 注：此为写进 character.yaml 的文件内容模板，非界面文案——保持纯常量，不做 i18n。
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
  const { t } = useI18n();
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
        if (alive) setMsg(t('npc.rp.loadFail'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [handle, t]);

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
          setMsg(t('npc.rp.yamlFixFirst', { err: parsed.error }));
          return;
        }
        const res = await api(`/api/npc-doc/${encodeURIComponent(handle)}/character`, 'PUT', { content: cur });
        if (!res.ok) {
          setMsg(t('npc.rp.saveFail', { status: res.status }));
          return;
        }
        setLoaded(cur);
      } else {
        const res = await api(`/api/npc-fewshot/${encodeURIComponent(handle)}`, 'PUT', { rows });
        if (!res.ok) {
          setMsg(t('npc.rp.saveFail', { status: res.status }));
          return;
        }
        setSavedRows(JSON.stringify(rows));
      }
      setMsg(t('npc.rp.saved'));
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
        setMsg(t('npc.rp.saveMacroFail', { status: res.status }));
        return;
      }
      setSavedEntries(JSON.stringify(entries));
      setMsg(t('npc.rp.macroSaved'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0 text-(--text)">
      {/* 变量(宏)表 */}
      <details className="border-b border-(--border) shrink-0">
        <summary className="px-3 py-1.5 text-xs text-(--text-dim) cursor-pointer select-none">
          {t('npc.rp.macros.summaryPre')}{'{{key}}'}{t('npc.rp.macros.summarySuf')}
          {macrosDirty && <span className="text-(--warn)"> ●</span>}
        </summary>
        <div className="px-3 pb-2 space-y-1">
          <p className="text-(--text-dim) text-[11px]">
            {t('npc.rp.macros.auto')}
            <code>{'{{charname}}'}</code>={displayName || t('npc.rp.macros.nickname')}、
            <code>{'{{handle}}'}</code>={handle}
            {t('npc.rp.macros.addCustom')}
          </p>
          {entries.map((e, i) => (
            <div key={i} className="flex items-center gap-1">
              <span className="text-(--text-dim) text-xs">{'{{'}</span>
              <input
                className="ui-input w-32"
                placeholder={t('npc.rp.macros.namePh')}
                value={e.k}
                onChange={(ev) => setEntries(entries.map((x, j) => (j === i ? { ...x, k: ev.target.value } : x)))}
              />
              <span className="text-(--text-dim) text-xs">{'}}'} =</span>
              <input
                className="ui-input flex-1"
                placeholder={t('npc.rp.macros.valuePh')}
                value={e.v}
                onChange={(ev) => setEntries(entries.map((x, j) => (j === i ? { ...x, v: ev.target.value } : x)))}
              />
              <Button
                variant="danger"
                size="sm"
                icon="ri-close-line"
                title={t('npc.rp.macros.removeVar')}
                onClick={() => setEntries(entries.filter((_, j) => j !== i))}
              />
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button size="sm" icon="ri-add-line" onClick={() => setEntries([...entries, { k: '', v: '' }])}>
              {t('npc.rp.macros.add')}
            </Button>
            <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy || !macrosDirty} onClick={() => void saveMacros()}>
              {t('npc.rp.macros.save')}
            </Button>
          </div>
        </div>
      </details>

      {/* 文档切换 + 工具条 */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) shrink-0">
        <Segmented
          value={doc}
          onChange={(d) => setDoc(d)}
          options={(['character', 'fewshot'] as const).map((d) => ({
            value: d,
            label: (
              <>
                {t(`npc.rp.doc.${d}`)}
                {(d === 'character' ? charDirty : rowsDirty) && <span className="text-(--warn)"> ●</span>}
              </>
            ),
          }))}
        />
        <div className="ml-auto flex items-center gap-1">
          {doc === 'character' && (
            <Button size="sm" icon="ri-layout-right-line" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? t('npc.rp.hidePreview') : t('npc.rp.showPreview')}
            </Button>
          )}
          {doc === 'character' && !cur.trim() && (
            <Button size="sm" icon="ri-file-add-line" onClick={() => setDraft(CHAR_TEMPLATE)}>
              {t('npc.rp.insertTemplate')}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon="ri-save-line"
            onClick={() => void saveDoc()}
            disabled={!dirty || busy || (doc === 'character' && !!parsed.error)}
          >
            {t('npc.rp.save')}
          </Button>
        </div>
      </div>
      {(msg || (doc === 'character' && parsed.error)) && (
        <div className={`px-3 py-1 text-[11px] ${doc === 'character' && parsed.error ? 'text-(--crit)' : 'text-(--text-dim)'}`}>
          {doc === 'character' && parsed.error ? t('npc.rp.yamlError', { err: parsed.error }) : msg}
        </div>
      )}

      {doc === 'character' ? (
        <div className="flex-1 flex min-h-0">
          {/* 左：YAML 语法高亮编辑 */}
          <div className={`${showPreview ? 'w-1/2 border-r border-(--border)' : 'w-full'} h-full overflow-auto min-h-0 bg-(--card)`}>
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
                <p className="text-(--crit) text-xs">{t('npc.rp.yamlPreviewUnavailable')}</p>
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

function renderLeaf(v: unknown, expand: (s: string) => string, emptyLabel: string): ReactNode {
  if (v == null) return <span className="text-(--text-dim)">—</span>;
  if (typeof v === 'string') return <Prose text={expand(v)} />;
  if (Array.isArray(v)) {
    if (!v.length) return <span className="text-(--text-dim)">{emptyLabel}</span>;
    return (
      <ul className="list-disc pl-5 space-y-0.5">
        {v.map((it, i) => (
          <li key={i}>{renderLeaf(it, expand, emptyLabel)}</li>
        ))}
      </ul>
    );
  }
  if (typeof v === 'object') {
    return (
      <div className="pl-2 space-y-0.5">
        {Object.entries(v as Record<string, unknown>).map(([k, val]) => (
          <div key={k}>
            <span className="text-(--text-dim) text-xs">{k}：</span> {renderLeaf(val, expand, emptyLabel)}
          </div>
        ))}
      </div>
    );
  }
  return <span>{String(v)}</span>;
}

function CharacterCard({ data, expand }: { data: unknown; expand: (s: string) => string }) {
  const { t } = useI18n();
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return <p className="text-(--text-dim) text-xs">{t('npc.rp.card.notObject')}</p>;
  }
  const entries = Object.entries(data as Record<string, unknown>);
  if (!entries.length) return <p className="text-(--text-dim) text-xs">{t('npc.rp.card.empty')}</p>;
  return (
    <div className="space-y-3">
      {entries.map(([k, v]) => (
        <div key={k}>
          <div className="text-(--accent) text-xs font-semibold mb-0.5">{k}</div>
          {renderLeaf(v, expand, t('npc.rp.card.emptyArr'))}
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
  const { t } = useI18n();
  const [genre, setGenre] = useState<BandExampleGenre>('帖子');
  const genreLabel = (g: BandExampleGenre): string => t(`npc.rp.genre.${GENRE_KEY[g]}`);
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
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-(--border) shrink-0">
        <Segmented
          value={genre}
          onChange={(g) => setGenre(g)}
          options={GENRES.map((g) => ({
            value: g,
            label: (
              <>
                {genreLabel(g)}
                <span className="text-[10px] text-(--text-dim)"> {countOf(g)}</span>
              </>
            ),
          }))}
        />
        <span className="ml-auto text-[11px] text-(--text-dim)">{t('npc.rp.fewshot.hint')}</span>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2 min-h-0">
        {!visible.length && <p className="text-(--text-dim) text-xs">{t('npc.rp.fewshot.empty')}</p>}
        {visible.map(({ r, i }, pos) => (
          <div key={i} className="rounded border border-(--border) p-2">
            <div className="flex items-center gap-1.5">
              <span className="text-(--text-dim) text-[11px] shrink-0">{t('npc.rp.fewshot.scene')}</span>
              <input
                className="ui-input flex-1"
                placeholder={t('npc.rp.fewshot.scenePh')}
                value={r.scene ?? ''}
                onChange={(ev) => patchRow(i, { scene: ev.target.value })}
              />
              <span className="text-(--text-dim) text-[11px] shrink-0">{t('npc.rp.fewshot.language')}</span>
              <input
                className="ui-input w-16"
                placeholder={t('npc.rp.fewshot.languagePh')}
                value={r.language ?? ''}
                onChange={(ev) => setLanguage(i, ev.target.value)}
              />
              <Button size="sm" icon="ri-arrow-up-s-line" disabled={pos === 0} onClick={() => moveRow(i, -1)} title={t('npc.rp.moveUp')} />
              <Button size="sm" icon="ri-arrow-down-s-line" disabled={pos === visible.length - 1} onClick={() => moveRow(i, 1)} title={t('npc.rp.moveDown')} />
              <Button variant="danger" size="sm" icon="ri-delete-bin-line" onClick={() => onChange(rows.filter((_, j) => j !== i))} title={t('npc.rp.deleteRow')} />
            </div>
            <div className="mt-1.5 space-y-1">
              {r.examples.map((ex, j) => (
                <div key={j} className="flex items-start gap-1">
                  <textarea
                    className="ui-input flex-1 resize-y"
                    rows={Math.min(6, ex.split('\n').length + 1)}
                    value={ex}
                    onChange={(ev) => patchRow(i, { examples: r.examples.map((x, k) => (k === j ? ev.target.value : x)) })}
                  />
                  <Button variant="danger" size="sm" icon="ri-close-line" onClick={() => patchRow(i, { examples: r.examples.filter((_, k) => k !== j) })} title={t('npc.rp.deleteExample')} />
                </div>
              ))}
              {r.examples.some((ex) => ex.includes('{{')) && (
                <p className="text-[11px] text-(--text-dim) whitespace-pre-wrap">
                  {t('npc.rp.macroExpanded')}{r.examples.filter((ex) => ex.includes('{{')).map((ex) => expand(ex)).join(' ｜ ')}
                </p>
              )}
              <Button size="sm" icon="ri-add-line" onClick={() => patchRow(i, { examples: [...r.examples, ''] })}>
                {t('npc.rp.fewshot.addExample')}
              </Button>
            </div>
          </div>
        ))}
        <Button size="sm" icon="ri-add-line" onClick={() => onChange([...rows, { genre, scene: '', examples: [''] }])}>
          {t('npc.rp.fewshot.addRow', { genre: genreLabel(genre) })}
        </Button>
      </div>
    </div>
  );
}
