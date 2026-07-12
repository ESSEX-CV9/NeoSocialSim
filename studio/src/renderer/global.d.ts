import type {
  ServiceId,
  ServiceMeta,
  StatusPayload,
  LogPayload,
  StudioConfig,
  WorldSummary,
  SnapshotInfo,
  ActiveWorld,
} from '../common/types';

export {};

declare global {
  interface Window {
    studio: {
      listServices: () => Promise<ServiceMeta[]>;
      getStatuses: () => Promise<StatusPayload[]>;
      getLogs: (id: ServiceId) => Promise<string[]>;
      start: (id: ServiceId) => Promise<void>;
      stop: (id: ServiceId) => Promise<void>;
      restart: (id: ServiceId) => Promise<void>;
      startAll: () => Promise<void>;
      stopAll: () => Promise<void>;
      getConfig: () => Promise<StudioConfig>;
      setConfig: (cfg: StudioConfig) => Promise<StudioConfig>;
      openExternal: (url: string) => Promise<void>;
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
      api: (method: string, path: string, body?: unknown) => Promise<unknown>;
      onStatus: (cb: (p: StatusPayload) => void) => () => void;
      onLog: (cb: (p: LogPayload) => void) => () => void;
      win: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
      };
    };
  }
}
