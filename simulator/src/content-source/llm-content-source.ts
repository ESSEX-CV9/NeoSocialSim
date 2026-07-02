import type { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import { runContextAssembly } from '../agents/ca.js';
import { runRpGeneration } from '../agents/rp.js';
import { buildPersonaPrompt, type PromptTarget } from '../prompt/persona-prompt.js';

/**
 * 大模型实时生成内容来源（设计 §5.1 / §6.4 的「实时单独生成」实现）：跑 CA 备料 → RP 生成两段。
 * CA 用只读工具按需取上下文，RP 拿下行桥拼好的角色提示词 + CA 的料生成文本。回写 Status 在互动时机单独走。
 * CA / RP 各按自己的调用环节配置解析模型（作者可给备料配便宜档、给内容生成配最强模型）。
 * 仅纯文本（配图属媒体阶段）。无 worldId / token / rp 环节无可用模型时安全返回 null（调用方按 degradePolicy 降级）。
 */
export class LlmContentSource implements ContentSource {
  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
  ) {}

  async render(req: ContentRequest, ctx: EngineCtx, _rng: () => number): Promise<RenderedContent | null> {
    const entity = req.entity;
    const worldId = ctx.tuning.worldId;
    if (!worldId || !entity.auth?.token) return null;
    // rp 环节无可用模型则整个跳过（先于 CA 判，别为发不出的内容烧备料 token）。
    const rp = this.llm.resolve('rp');
    if (!rp) return null;
    if (entity.flags.agentBusy) return null; // 防重入：一个 agent 回合正在跑
    entity.flags.agentBusy = true;
    try {
      const actionHint = req.shape === 'reply' ? '回复别人的一条帖' : '发一条顶层帖';
      // 1) CA 备料（agentic + 只读工具）；ca 环节无可用模型/失败 → 无料生成
      let material = '';
      const ca = this.llm.resolve('ca');
      if (ca) {
        try {
          const r = await runContextAssembly(ca.provider, ca.model, this.scheduler, this.api, this.adminToken, entity, actionHint);
          material = r.material;
        } catch (err) {
          ctx.log(`CA 备料失败 @${entity.profile.handle}（继续无料生成）：${String(err)}`);
        }
      }
      // 2) 下行桥拼角色提示词。回复是有对象的动作：传对方身份激活关系下行桥（三层取材），任务里点名对方。
      const parent = req.shape === 'reply' ? req.parentPost : undefined;
      const target: PromptTarget | undefined = parent?.authorHandle
        ? {
            userId: parent.authorId,
            handle: parent.authorHandle,
            ...(parent.authorName ? { displayName: parent.authorName } : {}),
          }
        : undefined;
      const task = parent
        ? `回复${target ? ` @${target.handle}` : ''}这条帖：「${parent.text}」。符合你的人设与当前状态。`
        : '发一条顶层帖，符合你的人设与当前状态。';
      const prompt = buildPersonaPrompt(this.dataDir, worldId, entity, task, ctx.tuning, target);
      // 3) RP 生成
      const text = await runRpGeneration(rp.provider, rp.model, this.scheduler, prompt.system, material);
      if (!text) return null;
      return { text, source: 'llm' };
    } catch (err) {
      ctx.log(`LLM 生成失败 @${entity.profile.handle}：${String(err)}`);
      return null;
    } finally {
      entity.flags.agentBusy = false;
    }
  }
}
