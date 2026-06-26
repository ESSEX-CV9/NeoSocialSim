/**
 * 一次性迁移：把旧格式 data/llm-config.json（顶层 provider + apiKey）转成规范新格式
 * （providers[] + highModel/lowModel="id|model"，与 server AgentRunner / admin llm-config 一致）。
 * 已是新格式（providers 非空）则跳过；迁移前备份到 llm-config.json.bak。
 * 跑：node scripts/migrate-llm-config.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(repoRoot, 'data', 'llm-config.json');

if (!existsSync(file)) {
  console.log('[migrate] data/llm-config.json 不存在，无需迁移。');
  process.exit(0);
}

const raw = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, ''));

if (Array.isArray(raw.providers) && raw.providers.length > 0) {
  console.log('[migrate] 已是新格式（providers 非空），跳过。');
  process.exit(0);
}

const apiKey =
  (typeof raw.apiKey === 'string' && raw.apiKey) ||
  (Array.isArray(raw.providers) ? raw.providers.find((p) => p.apiKey)?.apiKey : undefined);

if (!apiKey) {
  console.log('[migrate] 旧文件里没有可用 apiKey，无法迁移。请在编辑器 LLM 配置面板手动添加。');
  process.exit(1);
}

// 旧 provider 值（sim-lab 用 claude/gemini/deepseek；admin 用 anthropic/google/openai/deepseek）→ 规范 source。
const sourceMap = { claude: 'anthropic', anthropic: 'anthropic', gemini: 'google', google: 'google', openai: 'openai', deepseek: 'deepseek' };
const source = sourceMap[String(raw.provider ?? 'deepseek')] ?? 'deepseek';
const defaults = {
  deepseek: { name: 'DeepSeek', models: ['deepseek-chat', 'deepseek-reasoner'], def: 'deepseek-chat' },
  anthropic: { name: 'Claude', models: ['claude-haiku-4-5-20251001'], def: 'claude-haiku-4-5-20251001' },
  google: { name: 'Gemini', models: ['gemini-2.5-flash'], def: 'gemini-2.5-flash' },
  openai: { name: 'OpenAI', models: ['gpt-4o-mini'], def: 'gpt-4o-mini' },
};
const d = defaults[source];
const id = source; // 简单稳定的 id（与 source 同名）
const model = (typeof raw.model === 'string' && raw.model) || d.def;
const ref = `${id}|${model}`;

const next = {
  providers: [
    {
      id,
      name: d.name,
      source,
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      apiKey,
      models: d.models.includes(model) ? d.models : [model, ...d.models],
    },
  ],
  highModel: ref,
  lowModel: ref,
};

const bak = file + '.bak';
if (!existsSync(bak)) writeFileSync(bak, readFileSync(file), 'utf-8');
writeFileSync(file, JSON.stringify(next, null, 2), 'utf-8');
console.log(`[migrate] 已迁移：source=${source} model=${model}，备份在 ${bak}`);
