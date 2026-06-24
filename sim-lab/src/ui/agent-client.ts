/**
 * 浏览器侧 agent 客户端：只管调 node 端 /lab-api（跑 agent、读写配置/人设话术）。
 * 出快照 / 应用动作的纯函数在 engine/agent-bridge.ts（浏览器与 headless 共用）。
 */
import type {
  AgentSnapshot,
  AgentRunResult,
  AgentConfig,
  LlmStatus,
  PersonaPromptConfig,
  PersonaOverride,
  PersonaOverrides,
  ContentRequest,
  ContentResult,
} from '../agent-protocol';

export async function postContentGen(req: ContentRequest): Promise<ContentResult> {
  const res = await fetch('/lab-api/content/gen', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  return (await res.json()) as ContentResult;
}

export async function postAgentRun(snapshot: AgentSnapshot): Promise<AgentRunResult> {
  const res = await fetch('/lab-api/agent/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshot }),
  });
  return (await res.json()) as AgentRunResult;
}

export async function fetchLlmStatus(): Promise<LlmStatus> {
  return (await (await fetch('/lab-api/llm/status')).json()) as LlmStatus;
}

export async function fetchAgentConfig(): Promise<AgentConfig> {
  return (await (await fetch('/lab-api/agent/config')).json()) as AgentConfig;
}

export async function saveAgentConfig(cfg: Partial<AgentConfig>): Promise<AgentConfig> {
  const res = await fetch('/lab-api/agent/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  return (await res.json()) as AgentConfig;
}

export async function fetchPersonaPrompt(): Promise<PersonaPromptConfig> {
  return (await (await fetch('/lab-api/persona-prompt')).json()) as PersonaPromptConfig;
}

export async function savePersonaPrompt(cfg: PersonaPromptConfig): Promise<PersonaPromptConfig> {
  const res = await fetch('/lab-api/persona-prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  return (await res.json()) as PersonaPromptConfig;
}

export async function fetchPersonaOverrides(): Promise<PersonaOverrides> {
  return (await (await fetch('/lab-api/persona-overrides')).json()) as PersonaOverrides;
}

export async function savePersonaOverride(handle: string, override: PersonaOverride): Promise<PersonaOverrides> {
  const res = await fetch('/lab-api/persona-overrides', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handle, override }),
  });
  return (await res.json()) as PersonaOverrides;
}
