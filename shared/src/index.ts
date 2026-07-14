export * from './types/world.js';
export * from './types/user.js';
export * from './types/post.js';
export * from './types/api.js';
export * from './types/views.js';
export * from './types/dm.js';
export * from './types/trace.js';
export * from './types/simulator.js';
export * from './types/content-pool.js';
export * from './types/npc-profile.js';
export * from './types/post-forms.js';
export * from './types/persona.js';
export * from './types/prompt-preview.js';
export * from './types/status-preview.js';
export * from './types/llm-config.js';
export * from './types/param-refs.js';
export * from './types/lifeline.js';
export * from './types/npc-params.js';
export * from './types/inventory.js';
export * from './types/topic-dossier.js';
export * from './types/ambient.js';
export * from './types/agent-prompts.js';
export * from './types/scheduled.js';
export * from './types/history.js';
export * from './handle-guard.js';
export * from './calendar.js';

/** world.db 当前 schema 版本（PRAGMA user_version 口径）。server 的 migrate() 启动断言与此一致；
 *  编辑器导入 .world 包时以此做版本闸（包内 db 比 App 新 → 拒绝导入并提示升级 App）。 */
export const WORLD_DB_SCHEMA_VERSION = 19;
