import { join } from 'node:path';
import { existsSync, mkdirSync, createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, net } from 'electron';
import { UpdateManager, type UpdateInfo } from 'velopack';

/**
 * App 自更新（Velopack + GitHub Releases，设计见 docs/m5-app-update.md）：
 * · 常规更新：查最新版 → 下载（自动优先差量包）→ 调用方优雅停服后 applyAndQuit，Update.exe 替换 current/ 并重启。
 * · 版本切换：列 GitHub 全部 release，任选一版下载其全量包 → applyPackageAndQuit（升降级都走全量）。
 * 仅 Velopack 打包环境可用（dev / 裸 dist-app 下 supported=false，版本列表仍可看）。
 * 网络一律走 Electron net（Chromium 网络栈，系统代理生效）。
 */

/** 更新源：GitHub 仓库（Velopack 对 GitHub Releases 有专门支持，自动找 full/delta 资产）。 */
const REPO = 'ESSEX-CV9/NeoSocialSim';
const UPDATE_URL = `https://github.com/${REPO}`;
const PACK_ID = 'SocialSimStudio';

/** GitHub release 列表里的一行（版本切换用）。 */
export interface VersionRow {
  version: string;
  tag: string;
  publishedAt: string;
  /** 是否当前运行的版本。 */
  current: boolean;
  /** 该版本全量包资产的下载地址（缺失则不可切换到该版）。 */
  packageUrl: string | null;
  packageSize: number;
  /** Release 描述（更新说明）。 */
  notes: string;
}

/** 供 renderer 渲染「版本与更新」卡的完整状态快照。 */
export interface UpdateUiState {
  /** 本环境是否支持自更新（仅 Velopack 打包版；dev/裸 dist-app 为 false）。 */
  supported: boolean;
  currentVersion: string;
  checking: boolean;
  /** 有可用新版时的版本与更新说明（markdown）。 */
  available: { version: string; notes: string } | null;
  downloading: boolean;
  /** 下载进度 0-100。 */
  progress: number;
  /** 已下载完毕、等待「重启并更新」。 */
  downloaded: boolean;
  error: string | null;
  /** GitHub 全部 release（常驻版本列表；null=还没拉过）。 */
  versions: VersionRow[] | null;
  versionsError: string | null;
  /** 正在切换到某个指定版本（下载其全量包）。 */
  switching: { version: string; progress: number } | null;
}

export class Updater {
  private um: UpdateManager | null = null;
  private info: UpdateInfo | null = null;
  private state: UpdateUiState;
  private readonly emit: (s: UpdateUiState) => void;
  /** Velopack 便携根（Update.exe 所在层）；非 Velopack 环境为 null。 */
  private readonly rootDir: string | null;

  constructor(rootDir: string | null, onChange: (s: UpdateUiState) => void) {
    this.emit = onChange;
    this.rootDir = rootDir && existsSync(join(rootDir, 'Update.exe')) ? rootDir : null;
    let um: UpdateManager | null = null;
    if (app.isPackaged && this.rootDir) {
      try {
        um = new UpdateManager(UPDATE_URL);
      } catch {
        um = null;
      }
    }
    this.um = um;
    this.state = {
      supported: um !== null,
      currentVersion: app.getVersion(),
      checking: false,
      available: null,
      downloading: false,
      progress: 0,
      downloaded: false,
      error: null,
      versions: null,
      versionsError: null,
      switching: null,
    };
    // 上次下好没来得及装的更新（下载后没点重启就关了 App）：启动即恢复"待重启"态。
    try {
      const pending = um?.getUpdatePendingRestart();
      if (pending) {
        this.state.available = { version: pending.Version, notes: pending.NotesMarkdown };
        this.state.downloaded = true;
      }
    } catch {
      /* 无待装更新 */
    }
  }

  getState(): UpdateUiState {
    return this.state;
  }

  private set(patch: Partial<UpdateUiState>): void {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
  }

  async check(): Promise<UpdateUiState> {
    if (!this.um || this.state.checking || this.state.downloading) return this.state;
    this.set({ checking: true, error: null });
    // 检查更新顺带刷新常驻版本列表（并发拉，结果经 emit 推给面板；错误走自己的 versionsError 通道）。
    void this.listVersions();
    try {
      const info = await this.um.checkForUpdatesAsync();
      this.info = info;
      this.set({
        checking: false,
        available: info ? { version: info.TargetFullRelease.Version, notes: info.TargetFullRelease.NotesMarkdown } : null,
        downloaded: false,
        progress: 0,
      });
    } catch (e) {
      this.set({ checking: false, error: String(e instanceof Error ? e.message : e) });
    }
    return this.state;
  }

  async download(): Promise<UpdateUiState> {
    if (!this.um || !this.info || this.state.downloading || this.state.downloaded) return this.state;
    this.set({ downloading: true, progress: 0, error: null });
    try {
      await this.um.downloadUpdateAsync(this.info, (perc) => this.set({ progress: perc }));
      this.set({ downloading: false, downloaded: true, progress: 100 });
    } catch (e) {
      this.set({ downloading: false, error: String(e instanceof Error ? e.message : e) });
    }
    return this.state;
  }

  /**
   * 排队应用更新并退出：调用方先优雅停掉全部子服务再调本方法。
   * 返回 true = 已排队，调用方随后 app.quit()；Update.exe 等本进程退出后替换 current/ 并重启。
   */
  applyAndQuit(): boolean {
    if (!this.um) return false;
    const pending = this.info ?? this.um.getUpdatePendingRestart();
    if (!pending) return false;
    try {
      this.um.waitExitThenApplyUpdate(pending, false, true);
      return true;
    } catch (e) {
      this.set({ error: String(e instanceof Error ? e.message : e) });
      return false;
    }
  }

  /** 拉 GitHub 全部 release（常驻版本列表）。dev 下也可用（只读 API）。 */
  async listVersions(): Promise<UpdateUiState> {
    try {
      const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SocialSimStudio' },
      });
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      const rows = (await res.json()) as Array<{
        tag_name: string;
        published_at: string;
        body?: string;
        assets?: Array<{ name: string; browser_download_url: string; size: number }>;
      }>;
      const cur = this.state.currentVersion;
      const versions: VersionRow[] = rows.map((r) => {
        const version = r.tag_name.replace(/^v/i, '');
        const full = r.assets?.find((a) => a.name === `${PACK_ID}-${version}-full.nupkg`) ?? null;
        return {
          version,
          tag: r.tag_name,
          publishedAt: r.published_at,
          current: version === cur,
          packageUrl: full?.browser_download_url ?? null,
          packageSize: full?.size ?? 0,
          notes: r.body ?? '',
        };
      });
      this.set({ versions, versionsError: null });
    } catch (e) {
      this.set({ versionsError: String(e instanceof Error ? e.message : e) });
    }
    return this.state;
  }

  /**
   * 下载指定版本的全量包到 packages/（版本切换，升降级同路）。成功返回包路径；失败返回 null。
   * 下载走 Electron net（系统代理生效）。
   */
  async downloadVersion(version: string): Promise<string | null> {
    if (!this.rootDir || this.state.switching) return null;
    const row = this.state.versions?.find((v) => v.version === version);
    if (!row?.packageUrl) return null;
    this.set({ switching: { version, progress: 0 }, error: null });
    try {
      const res = await net.fetch(row.packageUrl, { headers: { 'User-Agent': 'SocialSimStudio' } });
      if (!res.ok || !res.body) throw new Error(`download ${res.status}`);
      const pkgDir = join(this.rootDir, 'packages');
      mkdirSync(pkgDir, { recursive: true });
      const pkgPath = join(pkgDir, `${PACK_ID}-${version}-full.nupkg`);
      const total = Number(res.headers.get('content-length')) || row.packageSize || 0;
      let got = 0;
      const counter = new Transform({
        transform: (chunk: Buffer, _enc, cb) => {
          got += chunk.length;
          if (total > 0) this.set({ switching: { version, progress: Math.min(99, Math.round((got / total) * 100)) } });
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(pkgPath));
      this.set({ switching: { version, progress: 100 } });
      return pkgPath;
    } catch (e) {
      this.set({ switching: null, error: String(e instanceof Error ? e.message : e) });
      return null;
    }
  }

  /**
   * 用指定的全量包替换程序并重启（版本切换的落地步）：spawn Update.exe 等本进程退出后 apply。
   * 调用方先优雅停服，成功返回 true 后随即 app.quit()。
   */
  applyPackageAndQuit(pkgPath: string): boolean {
    if (!this.rootDir || !existsSync(pkgPath)) return false;
    try {
      spawn(join(this.rootDir, 'Update.exe'), ['apply', '--waitPid', String(process.pid), '--package', pkgPath], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return true;
    } catch (e) {
      this.set({ switching: null, error: String(e instanceof Error ? e.message : e) });
      return false;
    }
  }
}
