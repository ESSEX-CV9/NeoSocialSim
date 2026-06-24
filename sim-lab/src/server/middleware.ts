/**
 * 【node-only】sim-lab 的 Vite dev 中间件：给沙盒加一条 node 侧通道 /lab-api/*，让浏览器 UI 能跑 agent（LLM 在 node）。
 * 端点：
 *   GET  /lab-api/llm/status      → LLM 是否就绪（不含 key）
 *   GET  /lab-api/agent/config    → 读 agent 旋钮
 *   POST /lab-api/agent/config    → 存 agent 旋钮
 *   POST /lab-api/agent/run       → { snapshot } 跑一次 agent，返回 { steps, actions, ... }
 * 重活（agent-host/llm 含 provider SDK）走动态 import，避免进 vite.config 的打包面。
 */
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function labApiPlugin(): Plugin {
  return {
    name: 'sim-lab-api',
    configureServer(server) {
      // use('/lab-api', ...) 下 req.url 已去掉挂载前缀（connect 行为）。
      server.middlewares.use('/lab-api', async (req, res) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const method = req.method ?? 'GET';
        try {
          if (method === 'GET' && url.startsWith('/llm/status')) {
            const { llmInfo } = await import('../engine/llm');
            return send(res, 200, llmInfo());
          }
          if (method === 'GET' && url.startsWith('/agent/config')) {
            const { loadAgentConfig } = await import('./agent-config');
            return send(res, 200, loadAgentConfig());
          }
          if (method === 'POST' && url.startsWith('/agent/config')) {
            const body = await readJson(req);
            const { saveAgentConfig } = await import('./agent-config');
            return send(res, 200, saveAgentConfig(body));
          }
          if (method === 'GET' && url.startsWith('/persona-overrides')) {
            const { loadOverrides } = await import('./persona-prompt');
            return send(res, 200, loadOverrides());
          }
          if (method === 'POST' && url.startsWith('/persona-overrides')) {
            const body = await readJson(req);
            const { saveOverride } = await import('./persona-prompt');
            return send(res, 200, saveOverride(String(body.handle), (body.override ?? {}) as never));
          }
          if (method === 'GET' && url.startsWith('/persona-prompt')) {
            const { loadPersonaPrompt } = await import('./persona-prompt');
            return send(res, 200, loadPersonaPrompt());
          }
          if (method === 'POST' && url.startsWith('/persona-prompt')) {
            const body = await readJson(req);
            const { savePersonaPrompt } = await import('./persona-prompt');
            return send(res, 200, savePersonaPrompt(body as never));
          }
          if (method === 'POST' && url.startsWith('/agent/run')) {
            const body = await readJson(req);
            const { runAgent } = await import('./agent-host');
            const result = await runAgent(body.snapshot as never);
            return send(res, 200, result);
          }
          if (method === 'POST' && url.startsWith('/content/gen')) {
            const body = await readJson(req);
            const { generateContent } = await import('./content-gen');
            const text = await generateContent(body as never);
            return send(res, 200, text ? { ok: true, text } : { ok: false, error: '生成失败或无 LLM 配置' });
          }
          return send(res, 404, { error: `未知端点 ${method} ${url}` });
        } catch (err) {
          return send(res, 500, { error: (err as Error).message });
        }
      });
    },
  };
}
