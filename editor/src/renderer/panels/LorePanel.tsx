import { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import ReactMarkdown from 'react-markdown';
import { useActiveWorld } from '../hooks/useActiveWorld.js';

/**
 * 设定文档面板（Obsidian 范式雏形）：浏览/编辑活动世界 lore/*.md（经编辑器后端代理社交站 admin）。
 * 左栏分组文件树（分组=子文件夹）+ 搜索；右栏源码/预览分屏 + [[双链]]可点 + 反向链接区。
 *
 * 单一消费者（lore preset = [lore, inspector]），故用本地组件态、不建 lore-bus；
 * 若 Part B 后续要独立反向链接面板再升格为 state/lore-bus.ts（同 pools-bus 范式）。
 */

const input = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
const btn = 'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer';
const btnPrimary = 'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer';
/** react-markdown 输出无样式，给基本排版（Tailwind 任意子选择器变体）。 */
const mdClass =
  'text-sm text-(--text) leading-relaxed break-words ' +
  '[&_h1]:text-lg [&_h1]:font-bold [&_h1]:my-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:my-2 [&_h3]:font-semibold [&_h3]:my-1.5 ' +
  '[&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1.5 ' +
  '[&_code]:bg-(--chip) [&_code]:px-1 [&_code]:rounded [&_code]:text-[12px] [&_pre]:bg-(--chip) [&_pre]:p-2 [&_pre]:rounded [&_pre]:overflow-x-auto ' +
  '[&_a]:text-(--blue) [&_blockquote]:border-l-2 [&_blockquote]:border-(--border) [&_blockquote]:pl-2 [&_blockquote]:text-(--dim) [&_hr]:border-(--border) [&_hr]:my-2';

interface LoreFile {
  filename: string;
  summary: string;
  sizeBytes: number;
  outlinks: string[];
}
interface LoreSearchHit {
  filename: string;
  line: number;
  snippet: string;
  count: number;
}

const base = (): string => window.editor.backendUrl;
/** 路径含中文+子文件夹斜杠：逐段编码、保留 '/'。 */
const encPath = (p: string): string => p.split('/').map(encodeURIComponent).join('/');
const stripMd = (s: string): string => s.replace(/\.md$/i, '');

/** [[name]] → 候选文件名：先精确相对路径（去 .md），再唯一 basename；否则 null（悬空链接）。 */
function resolveLink(name: string, files: LoreFile[]): string | null {
  const target = stripMd(name.trim());
  const exact = files.find((f) => stripMd(f.filename) === target);
  if (exact) return exact.filename;
  const baseName = target.split('/').pop();
  const byBase = files.filter((f) => stripMd(f.filename.split('/').pop() ?? '') === baseName);
  return byBase.length === 1 ? byBase[0]!.filename : null;
}

function groupOf(filename: string): string {
  const i = filename.lastIndexOf('/');
  return i < 0 ? '' : filename.slice(0, i);
}
function leafOf(filename: string): string {
  const i = filename.lastIndexOf('/');
  return i < 0 ? filename : filename.slice(i + 1);
}

export function LorePanel(_props: IDockviewPanelProps) {
  const world = useActiveWorld();
  const [files, setFiles] = useState<LoreFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);

  // 选中文件的编辑态
  const [loaded, setLoaded] = useState('');
  const [draft, setDraft] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [view, setView] = useState<'split' | 'source' | 'preview'>('split');
  const [confirmDel, setConfirmDel] = useState(false);

  // 新建表单
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newGroup, setNewGroup] = useState('');

  // 搜索
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<LoreSearchHit[] | null>(null);

  async function reload(): Promise<void> {
    try {
      const res = await fetch(`${base()}/api/lore`);
      if (!res.ok) throw new Error(`backend ${res.status}`);
      const data = (await res.json()) as { files: LoreFile[] };
      setFiles(data.files);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  // 跟随活动世界：切世界重拉、清选中
  useEffect(() => {
    setSel(null);
    setHits(null);
    setQuery('');
    void reload();
  }, [world.id]);

  // 载入选中文件
  useEffect(() => {
    if (!sel) {
      setLoaded('');
      setDraft('');
      return;
    }
    let alive = true;
    setConfirmDel(false);
    setMsg(null);
    void (async () => {
      try {
        const res = await fetch(`${base()}/api/lore/${encPath(sel)}`);
        if (!res.ok) throw new Error(`${res.status}`);
        const data = (await res.json()) as { filename: string; content: string };
        if (!alive) return;
        setLoaded(data.content);
        setDraft(data.content);
      } catch (e) {
        if (alive) setMsg(`读取失败：${String(e)}`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sel]);

  const dirty = draft !== loaded;
  const groups = useMemo(() => [...new Set((files ?? []).map((f) => groupOf(f.filename)))].sort(), [files]);

  // 反向链接：哪些文件的 outlinks 解析到当前选中文件
  const backlinks = useMemo(() => {
    if (!sel || !files) return [];
    return files.filter((f) => f.filename !== sel && f.outlinks.some((o) => resolveLink(o, files) === sel));
  }, [sel, files]);

  async function save(): Promise<void> {
    if (!sel) return;
    try {
      const res = await fetch(`${base()}/api/lore/${encPath(sel)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: draft }),
      });
      if (!res.ok) {
        setMsg(`保存失败：${res.status}`);
        return;
      }
      setLoaded(draft);
      setMsg('已保存');
      await reload();
    } catch (e) {
      setMsg(`保存失败：${String(e)}`);
    }
  }

  async function remove(): Promise<void> {
    if (!sel) return;
    try {
      const res = await fetch(`${base()}/api/lore/${encPath(sel)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) {
        setMsg(`删除失败：${res.status}`);
        return;
      }
      setSel(null);
      setConfirmDel(false);
      await reload();
    } catch (e) {
      setMsg(`删除失败：${String(e)}`);
    }
  }

  async function create(): Promise<void> {
    const name = newName.trim();
    if (!name) return;
    const leaf = name.endsWith('.md') ? name : `${name}.md`;
    const g = newGroup.trim().replace(/^\/+|\/+$/g, '');
    const filename = g ? `${g}/${leaf}` : leaf;
    const template = `# ${stripMd(leafOf(filename))}\n\n`;
    try {
      const res = await fetch(`${base()}/api/lore/${encPath(filename)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: template }),
      });
      if (!res.ok) {
        setMsg(`新建失败：${res.status}`);
        return;
      }
      setCreating(false);
      setNewName('');
      setNewGroup('');
      await reload();
      setSel(filename);
    } catch (e) {
      setMsg(`新建失败：${String(e)}`);
    }
  }

  async function runSearch(): Promise<void> {
    const q = query.trim();
    if (!q) {
      setHits(null);
      return;
    }
    try {
      const res = await fetch(`${base()}/api/lore/search?q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(`${res.status}`);
      const data = (await res.json()) as { hits: LoreSearchHit[] };
      setHits(data.hits);
    } catch (e) {
      setMsg(`搜索失败：${String(e)}`);
    }
  }

  // 预览：把 [[name]] 预处理成 markdown 链接（lore: 方案），交给自定义 a 渲染器拦截点击
  const previewSrc = useMemo(
    () => draft.replace(/\[\[([^\]]+)\]\]/g, (_m, n: string) => `[${n.trim()}](lore:${encodeURIComponent(n.trim())})`),
    [draft],
  );

  function renderLink(props: { href?: string | undefined; children?: React.ReactNode }): React.ReactElement {
    const { href, children } = props;
    if (href?.startsWith('lore:')) {
      const target = resolveLink(decodeURIComponent(href.slice(5)), files ?? []);
      return (
        <span
          className={`cursor-pointer underline ${target ? 'text-(--blue)' : 'text-(--pink)'}`}
          title={target ?? '未找到对应文档'}
          onClick={() => target && setSel(target)}
        >
          {children}
        </span>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  return (
    <div className="flex h-full min-h-0 text-(--text)">
      {/* 左栏：搜索 + 文件树 */}
      <div className="w-60 shrink-0 border-r border-(--border) flex flex-col min-h-0">
        <div className="p-2 border-b border-(--border) space-y-1">
          <div className="flex gap-1">
            <input
              className={`${input} flex-1`}
              placeholder="全文搜索…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
            />
            <button className={btn} onClick={() => void runSearch()} title="搜索">
              <i className="ri-search-line" />
            </button>
            {hits !== null && (
              <button className={btn} onClick={() => { setHits(null); setQuery(''); }} title="清除">
                <i className="ri-close-line" />
              </button>
            )}
          </div>
          <button className={`${btn} w-full`} onClick={() => setCreating((c) => !c)}>
            <i className="ri-add-line" /> 新建
          </button>
          {creating && (
            <div className="space-y-1 pt-1">
              <input className={`${input} w-full`} placeholder="文件名（自动补 .md）" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <input className={`${input} w-full`} placeholder="子文件夹（可选）" list="lore-groups" value={newGroup} onChange={(e) => setNewGroup(e.target.value)} />
              <datalist id="lore-groups">{groups.filter(Boolean).map((g) => <option key={g} value={g} />)}</datalist>
              <div className="flex gap-1">
                <button className={`${btnPrimary} flex-1`} onClick={() => void create()}>创建</button>
                <button className={btn} onClick={() => setCreating(false)}>取消</button>
              </div>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 min-h-0">
          {error && <p className="text-(--pink) text-xs px-1 py-2">后端不可达：{error}</p>}
          {!error && files === null && <p className="text-(--dim) text-xs px-1 py-2">加载中…</p>}
          {hits !== null ? (
            <SearchResults hits={hits} onOpen={(f) => setSel(f)} />
          ) : (
            <FileTree files={files ?? []} groups={groups} sel={sel} onSelect={setSel} />
          )}
        </div>
      </div>

      {/* 右栏：编辑 + 预览 + 反向链接 */}
      <div className="flex-1 flex flex-col min-h-0">
        {!sel ? (
          <div className="flex-1 grid place-items-center text-(--dim) text-sm">选一个文档，或点「新建」。</div>
        ) : (
          <>
            <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border)">
              <span className="text-xs truncate" title={sel}>{sel}</span>
              {dirty && <span className="text-(--amber) text-xs" title="未保存">●</span>}
              <div className="ml-auto flex items-center gap-1">
                <div className="flex rounded-lg overflow-hidden border border-(--border)">
                  {(['source', 'split', 'preview'] as const).map((v) => (
                    <button
                      key={v}
                      className={`px-2 py-1 text-xs cursor-pointer ${view === v ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
                      onClick={() => setView(v)}
                    >
                      {v === 'source' ? '源码' : v === 'split' ? '分屏' : '预览'}
                    </button>
                  ))}
                </div>
                <button className={btnPrimary} onClick={() => void save()} disabled={!dirty}><i className="ri-save-line" /> 保存</button>
                {confirmDel ? (
                  <>
                    <button className={`${btn} text-(--pink)`} onClick={() => void remove()}>确认删除</button>
                    <button className={btn} onClick={() => setConfirmDel(false)}>取消</button>
                  </>
                ) : (
                  <button className={`${btn} text-(--pink)`} onClick={() => setConfirmDel(true)} title="删除"><i className="ri-delete-bin-line" /></button>
                )}
              </div>
            </div>
            {msg && <div className="px-3 py-1 text-[11px] text-(--dim)">{msg}</div>}

            <div className="flex-1 flex min-h-0">
              {view !== 'preview' && (
                <textarea
                  className={`min-h-0 ${view === 'split' ? 'w-1/2 border-r border-(--border)' : 'w-full'} h-full resize-none bg-(--chip) text-(--text) font-mono text-xs leading-relaxed p-3 outline-none`}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  spellCheck={false}
                />
              )}
              {view !== 'source' && (
                <div className={`${view === 'split' ? 'w-1/2' : 'w-full'} h-full overflow-y-auto p-3 min-h-0`}>
                  <div className={mdClass}>
                    <ReactMarkdown components={{ a: renderLink }}>{previewSrc}</ReactMarkdown>
                  </div>
                  {backlinks.length > 0 && (
                    <div className="mt-4 pt-2 border-t border-(--border)">
                      <div className="text-[11px] text-(--dim) mb-1">反向链接（{backlinks.length}）</div>
                      <div className="space-y-1">
                        {backlinks.map((f) => (
                          <button key={f.filename} className="block w-full text-left text-xs text-(--blue) hover:underline cursor-pointer truncate" onClick={() => setSel(f.filename)}>
                            <i className="ri-links-line mr-1" />{f.filename}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function FileTree({ files, groups, sel, onSelect }: {
  files: LoreFile[];
  groups: string[];
  sel: string | null;
  onSelect: (f: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  if (!files.length) return <p className="text-(--dim) text-xs px-1 py-2">暂无设定文档，点「新建」。</p>;
  return (
    <div className="space-y-1">
      {groups.map((g) => {
        const items = files.filter((f) => groupOf(f.filename) === g);
        return (
          <div key={g}>
            <div className="flex items-center gap-1 text-[11px] text-(--dim) px-1 py-0.5">
              <button onClick={() => setCollapsed((c) => ({ ...c, [g]: !c[g] }))} className="cursor-pointer">
                <i className={collapsed[g] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} />
              </button>
              <span className="truncate">{g === '' ? '未分组' : g}</span>
              <span className="ml-auto opacity-60">{items.length}</span>
            </div>
            {!collapsed[g] && items.map((f) => (
              <button
                key={f.filename}
                className={`w-full text-left pl-5 pr-2 py-1 rounded-lg border text-xs cursor-pointer ${sel === f.filename ? 'bg-(--chip) border-(--blue)' : 'bg-transparent border-(--border) hover:bg-(--chip)'}`}
                onClick={() => onSelect(f.filename)}
              >
                <div className="truncate">{leafOf(f.filename)}</div>
                {f.summary && <div className="text-(--dim) text-[11px] truncate">{f.summary}</div>}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function SearchResults({ hits, onOpen }: { hits: LoreSearchHit[]; onOpen: (f: string) => void }) {
  if (!hits.length) return <p className="text-(--dim) text-xs px-1 py-2">无匹配。</p>;
  return (
    <div className="space-y-1">
      <div className="text-[11px] text-(--dim) px-1">{hits.length} 个文档命中</div>
      {hits.map((h) => (
        <button
          key={h.filename}
          className="w-full text-left px-2 py-1 rounded-lg border border-(--border) bg-transparent hover:bg-(--chip) text-xs cursor-pointer"
          onClick={() => onOpen(h.filename)}
        >
          <div className="flex items-center gap-1 truncate">
            <span className="truncate">{h.filename}</span>
            <span className="ml-auto text-[10px] text-(--amber)">×{h.count}</span>
          </div>
          <div className="text-(--dim) text-[11px] truncate">第 {h.line} 行：{h.snippet}</div>
        </button>
      ))}
    </div>
  );
}
