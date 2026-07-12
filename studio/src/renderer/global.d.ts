import type { ServiceId, ServiceMeta, StatusPayload, LogPayload, StudioConfig } from '../common/types';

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
      onStatus: (cb: (p: StatusPayload) => void) => () => void;
      onLog: (cb: (p: LogPayload) => void) => () => void;
    };
  }
}
