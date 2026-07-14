import type {
  ServiceId,
  ServiceMeta,
  StatusPayload,
  LogPayload,
  StudioConfig,
  LaunchMode,
  WorldSummary,
  SnapshotInfo,
  ActiveWorld,
} from '../main/types';
import type { UpdateUiState } from '../main/updater';
import type { ExportResult, ImportResult } from '../main/world-transfer';

export {};

// prismjs 语言子模块无类型声明，仅作副作用引入（注册 YAML 语法到 Prism）。
declare module 'prismjs/components/prism-yaml';

declare global {
  interface Window {
    editor: {
      /** 编辑器后端地址，renderer 一切数据从此处取。 */
      backendUrl: string;
      /** 在系统默认浏览器打开外部 URL（真人「进去玩」 / 打开网站）。 */
      openExternal: (url: string) => Promise<void>;
      /** 拖拽文件取真实路径（.world 导入拖放用）。 */
      getPathForFile: (file: File) => string;
      /** 自绘标题栏窗口控制（无边框窗口）。 */
      win: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
      };
    };
    /** 合并后的进程/世界管理面（原 studio 总控）：进程起停 + 世界快照/复制/基线 + 端口配置。 */
    host: {
      listServices: () => Promise<ServiceMeta[]>;
      getStatuses: () => Promise<StatusPayload[]>;
      getLogs: (id: ServiceId) => Promise<string[]>;
      start: (id: ServiceId) => Promise<void>;
      stop: (id: ServiceId) => Promise<void>;
      restart: (id: ServiceId) => Promise<void>;
      startAll: () => Promise<void>;
      stopAll: () => Promise<void>;
      getConfig: () => Promise<StudioConfig>;
      setConfig: (cfg: Partial<StudioConfig>) => Promise<StudioConfig>;
      setLaunchMode: (mode: LaunchMode) => Promise<{ ok: boolean; mode: LaunchMode; reason?: string }>;
      packagedReady: () => Promise<boolean>;
      restartBackend: () => Promise<void>;
      killOrphans: () => Promise<{ killed: number }>;
      updateState: () => Promise<UpdateUiState | undefined>;
      updateCheck: () => Promise<UpdateUiState | undefined>;
      updateDownload: () => Promise<UpdateUiState | undefined>;
      updateApply: () => Promise<boolean>;
      onUpdateEvent: (cb: (s: UpdateUiState) => void) => () => void;
      updateVersions: () => Promise<UpdateUiState | undefined>;
      updateSwitch: (version: string) => Promise<boolean>;
      worldExport: (id: string) => Promise<ExportResult>;
      worldImport: (filePath: string | null, newId: string | null) => Promise<ImportResult>;
      listWorlds: () => Promise<WorldSummary[]>;
      activeWorld: () => Promise<ActiveWorld | null>;
      activateWorld: (id: string) => Promise<void>;
      copyWorld: (id: string, newId: string) => Promise<void>;
      listSnapshots: (id: string) => Promise<SnapshotInfo[]>;
      createSnapshot: (name: string, desc?: string) => Promise<void>;
      restoreSnapshot: (id: string, name: string) => Promise<void>;
      deleteSnapshot: (id: string, name: string) => Promise<void>;
      setBaseline: (id: string) => Promise<void>;
      restoreBaseline: (id: string) => Promise<void>;
      onStatus: (cb: (p: StatusPayload) => void) => () => void;
      onLog: (cb: (p: LogPayload) => void) => () => void;
    };
  }
}
