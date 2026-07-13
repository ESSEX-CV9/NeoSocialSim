/**
 * 编辑器背景图（编辑器全局、纯前端，不依赖后端也不随世界切换）：
 * 铺到 #root 画布层（玻璃面板照旧半透覆盖）。默认用内置图 default-background.jpg（随包），
 * 用户可换成自定义图（存 IndexedDB，离线持久）或清成无图。改动即时应用 + 广播给设置面板刷新预览。
 */
import defaultBg from '../assets/default-background.jpg';

export type BgMode = 'default' | 'custom' | 'none';
interface BgRecord {
  mode: BgMode;
  blob?: Blob;
}

const DB_NAME = 'socialsim-editor';
const STORE = 'kv';
const KEY = 'background';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readRecord(): Promise<BgRecord> {
  try {
    const db = await openDb();
    return await new Promise<BgRecord>((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve((r.result as BgRecord) ?? { mode: 'default' });
      r.onerror = () => resolve({ mode: 'default' });
    });
  } catch {
    return { mode: 'default' };
  }
}

async function writeRecord(rec: BgRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rec, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** 当前用于预览/显示的背景态（url 为空 = 无图）。 */
export interface BgState {
  mode: BgMode;
  url: string;
}

let objectUrl: string | null = null; // 自定义图的 object URL，换图时回收
let current: BgState = { mode: 'default', url: defaultBg };

const listeners = new Set<(s: BgState) => void>();
export function subscribeBackground(cb: (s: BgState) => void): () => void {
  listeners.add(cb);
  cb(current);
  return () => {
    listeners.delete(cb);
  };
}
function emit(): void {
  for (const cb of listeners) cb(current);
}

/** 把当前态铺到 #root：有图设 --bg-image + data-editor-bg，无图清掉回落主题画布。 */
function paint(): void {
  const root = document.getElementById('root');
  if (!root) return;
  if (current.url) {
    document.documentElement.style.setProperty('--bg-image', `url("${current.url}")`);
    root.setAttribute('data-editor-bg', '1');
  } else {
    document.documentElement.style.removeProperty('--bg-image');
    root.removeAttribute('data-editor-bg');
  }
}

function setCurrent(next: BgState): void {
  if (objectUrl && next.url !== objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  current = next;
  paint();
  emit();
}

/** 应用已保存的背景（App 启动调一次）。 */
export async function applyEditorBackground(): Promise<void> {
  const rec = await readRecord();
  if (rec.mode === 'custom' && rec.blob) {
    objectUrl = URL.createObjectURL(rec.blob);
    setCurrent({ mode: 'custom', url: objectUrl });
  } else if (rec.mode === 'none') {
    setCurrent({ mode: 'none', url: '' });
  } else {
    setCurrent({ mode: 'default', url: defaultBg });
  }
}

/** 设为自定义图（存 IndexedDB，离线持久）。 */
export async function setBackgroundFile(file: Blob): Promise<void> {
  await writeRecord({ mode: 'custom', blob: file });
  objectUrl = URL.createObjectURL(file);
  setCurrent({ mode: 'custom', url: objectUrl });
}

/** 恢复内置默认背景图。 */
export async function restoreDefaultBackground(): Promise<void> {
  await writeRecord({ mode: 'default' });
  setCurrent({ mode: 'default', url: defaultBg });
}

/** 清成无背景（回落纯主题画布）。 */
export async function clearBackground(): Promise<void> {
  await writeRecord({ mode: 'none' });
  setCurrent({ mode: 'none', url: '' });
}
