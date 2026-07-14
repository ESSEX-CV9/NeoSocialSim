import { app } from 'electron';
import { UpdateManager, type UpdateInfo } from 'velopack';

/**
 * App 自更新（Velopack + GitHub Releases，设计见 docs/m5-app-update.md）：
 * 查新版 → 下载（自动优先差量包）→ 调用方优雅停服后 waitExitThenApplyUpdate + app.quit()，
 * Update.exe 接手替换 current/ 并重启。仅 Velopack 打包环境可用（dev / 裸 dist-app 下 supported=false）。
 */

/** 更新源：GitHub 仓库首页 URL（Velopack 对 GitHub Releases 有专门支持，自动找 full/delta 资产）。 */
const UPDATE_URL = 'https://github.com/ESSEX-CV9/NeoSocialSim';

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
}

export class Updater {
  private um: UpdateManager | null = null;
  private info: UpdateInfo | null = null;
  private state: UpdateUiState;
  private readonly emit: (s: UpdateUiState) => void;

  constructor(onChange: (s: UpdateUiState) => void) {
    this.emit = onChange;
    let um: UpdateManager | null = null;
    if (app.isPackaged) {
      try {
        um = new UpdateManager(UPDATE_URL);
      } catch {
        um = null; // 非 Velopack 布局（裸 dist-app）：不支持自更新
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
}
