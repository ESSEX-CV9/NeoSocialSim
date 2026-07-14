import { dialog, type BrowserWindow } from 'electron';
import AdmZip from 'adm-zip';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORLD_DB_SCHEMA_VERSION } from '@socialsim/shared';

/**
 * 世界导入/导出（.world = 世界文件夹的 zip，设计见 docs/m5-app-update.md 讨论与 m5 设计对齐）：
 * · 导出 = 黑名单剔除法——整个世界文件夹只剔 snapshots/（备份史）与 sim-trace.db*（调试轨迹），
 *   其余（world.db/media/lore/npc-state/players/topics/…以及将来新增的任何世界文件）全部自动在包里。
 * · 活动世界的 db 正被写：先停模拟器做临时快照拿一致性副本顶替三件（world.db/world.json/npc-state.db）；
 *   非活动世界（或 server 没起）没人在写，直接拷。
 * · 导入 = 解包到 data/worlds/<id>；id 冲突交回 UI 要新 id；世界数据库版本比 App 新则拒绝。
 */

const EXPORT_TMP_SNAPSHOT = 'export-tmp';

export interface TransferDeps {
  dataDir: string;
  activeWorldId(): Promise<string | null>;
  /** 给活动世界做/删快照（server admin 代理）。 */
  createSnapshot(name: string, desc?: string): Promise<unknown>;
  deleteSnapshot(worldId: string, name: string): Promise<unknown>;
  withSimulatorStopped<T>(fn: () => Promise<T>): Promise<T>;
}

export type ExportResult = { ok: true; path: string } | { canceled: true } | { error: string };
export type ImportResult =
  | { ok: true; id: string }
  | { canceled: true }
  | { conflict: true; id: string; path: string }
  | { error: string };

/** 黑名单剔除法收集：剔 snapshots/、sim-trace.db*；useSnapshotDbs 时三件 db/meta 由快照副本顶替。 */
function addDir(zip: AdmZip, root: string, rel: string, useSnapshotDbs: boolean): void {
  for (const e of readdirSync(join(root, rel || '.'), { withFileTypes: true })) {
    const isTop = rel === '';
    if (isTop && e.name === 'snapshots') continue;
    if (isTop && (e.name === 'sim-trace.db' || e.name.startsWith('sim-trace.db-'))) continue;
    if (
      isTop &&
      useSnapshotDbs &&
      (e.name === 'world.json' ||
        e.name === 'world.db' ||
        e.name.startsWith('world.db-') ||
        e.name === 'npc-state.db' ||
        e.name.startsWith('npc-state.db-'))
    )
      continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) addDir(zip, root, r, useSnapshotDbs);
    else zip.addLocalFile(join(root, r), rel || undefined);
  }
}

export async function exportWorld(
  deps: TransferDeps,
  worldId: string,
  win: BrowserWindow | null,
  targetPath?: string | null,
): Promise<ExportResult> {
  const worldDir = join(deps.dataDir, 'worlds', worldId);
  if (!existsSync(join(worldDir, 'world.json'))) return { error: `世界 "${worldId}" 不存在` };

  let filePath = targetPath ?? null;
  if (!filePath) {
    const opts = {
      defaultPath: `${worldId}.world`,
      filters: [{ name: 'SocialSim World', extensions: ['world'] }],
    };
    const save = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (save.canceled || !save.filePath) return { canceled: true };
    filePath = save.filePath;
  }

  // server 没起（activeWorldId 抛错/空）= 没有进程在写这个世界，按非活动处理直接拷。
  let isActive = false;
  try {
    isActive = (await deps.activeWorldId()) === worldId;
  } catch {
    isActive = false;
  }

  let snapDir: string | null = null;
  try {
    if (isActive) {
      await deps.withSimulatorStopped(async () => {
        await deps.deleteSnapshot(worldId, EXPORT_TMP_SNAPSHOT).catch(() => {});
        await deps.createSnapshot(EXPORT_TMP_SNAPSHOT, '导出用临时快照');
      });
      snapDir = join(worldDir, 'snapshots', EXPORT_TMP_SNAPSHOT);
      if (!existsSync(join(snapDir, 'world.db'))) return { error: '导出快照未生成（server 是否在运行？）' };
    }
    const zip = new AdmZip();
    addDir(zip, worldDir, '', snapDir !== null);
    if (snapDir) {
      for (const f of readdirSync(snapDir)) {
        if (f === '_snapshot.json') continue; // 快照元数据不属于世界内容
        zip.addLocalFile(join(snapDir, f));
      }
    }
    zip.writeZip(filePath);
    return { ok: true, path: filePath };
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e) };
  } finally {
    if (snapDir) await deps.deleteSnapshot(worldId, EXPORT_TMP_SNAPSHOT).catch(() => {});
  }
}

export async function importWorld(
  deps: TransferDeps,
  filePath: string | null,
  overrideId: string | null,
  win: BrowserWindow | null,
): Promise<ImportResult> {
  let src = filePath;
  if (!src) {
    const opts = {
      filters: [{ name: 'SocialSim World', extensions: ['world', 'zip'] }],
      properties: ['openFile' as const],
    };
    const open = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (open.canceled || !open.filePaths[0]) return { canceled: true };
    src = open.filePaths[0];
  }

  try {
    const zip = new AdmZip(src);
    const metaEntry = zip.getEntry('world.json');
    if (!metaEntry) return { error: '不是有效的世界包（缺 world.json）' };
    const dbEntry = zip.getEntry('world.db');
    if (!dbEntry) return { error: '不是有效的世界包（缺 world.db）' };

    // 版本闸：sqlite 文件头 60–63 字节即 PRAGMA user_version（大端）。包里的比 App 认识的新 → 拒绝。
    const db = dbEntry.getData();
    const dbVersion = db.length >= 64 ? db.readUInt32BE(60) : 0;
    if (dbVersion > WORLD_DB_SCHEMA_VERSION) {
      return { error: `这个世界来自更新版本的 App（数据版本 ${dbVersion} > 本机支持 ${WORLD_DB_SCHEMA_VERSION}），请先升级 App 再导入` };
    }

    const meta = JSON.parse(metaEntry.getData().toString('utf-8').replace(/^﻿/, '')) as { id?: string };
    const srcId = typeof meta.id === 'string' && meta.id ? meta.id : null;
    if (!srcId && !overrideId) return { error: '世界包元数据缺 id' };
    const id = overrideId ?? srcId!;
    if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(id)) return { error: `世界 id 格式不合法："${id}"` };

    const target = join(deps.dataDir, 'worlds', id);
    if (existsSync(target)) return overrideId ? { error: `世界 "${id}" 已存在` } : { conflict: true, id, path: src };

    zip.extractAllTo(target, false);
    if (overrideId && srcId !== overrideId) {
      // 改名导入：world.json 的 id 必须与文件夹名一致。
      const mp = join(target, 'world.json');
      const m = JSON.parse(readFileSync(mp, 'utf-8').replace(/^﻿/, '')) as Record<string, unknown>;
      m.id = overrideId;
      writeFileSync(mp, JSON.stringify(m, null, 2), 'utf-8');
    }
    return { ok: true, id };
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e) };
  }
}
