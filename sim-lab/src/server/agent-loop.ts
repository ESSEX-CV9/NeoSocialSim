/**
 * 【node-only】沙盒 agentic 循环：照搬 simulator/src/llm/agent-runtime.ts 的机制（发消息→模型返回工具调用→执行→回灌→继续），
 * 但上下文/工具换成沙盒版（操作内存世界视图），不拖真栈的 ToolContext 与 logger。
 * 装回 simulator 时用真 AgentRuntime + 真工具，这里是沙盒脚手架。
 */
import type { LLMProvider, LLMMessage, ContentBlock, ToolDefinition } from '../../../simulator/src/llm/types';
import type { AgentStep } from '../agent-protocol';

interface LoopTools {
  definitions: ToolDefinition[];
  execute(name: string, input: Record<string, unknown>): Promise<string>;
}

export interface LoopResult {
  finalText: string;
  steps: AgentStep[];
  tokens: { input: number; output: number };
}

export async function runLoop(
  provider: LLMProvider,
  model: string,
  tools: LoopTools,
  systemPrompt: string,
  userMessage: string,
  maxSteps: number,
): Promise<LoopResult> {
  const steps: AgentStep[] = [];
  const tokens = { input: 0, output: 0 };
  const messages: LLMMessage[] = [{ role: 'user', content: userMessage }];

  for (let step = 1; step <= maxSteps; step++) {
    const res = await provider.chat({ system: systemPrompt, messages, tools: tools.definitions, model });
    tokens.input += res.usage.inputTokens;
    tokens.output += res.usage.outputTokens;

    const textBlocks = res.content.filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text');
    const toolCalls = res.content.filter((b): b is ContentBlock & { type: 'tool_use' } => b.type === 'tool_use');

    if (textBlocks.length > 0) {
      steps.push({ step, role: 'assistant', content: textBlocks.map((b) => b.text).join('\n') });
    }

    if (toolCalls.length === 0 || res.stopReason === 'end_turn') {
      return { finalText: textBlocks.map((b) => b.text).join('\n'), steps, tokens };
    }

    messages.push({ role: 'assistant', content: res.content });

    const toolResults: ContentBlock[] = [];
    for (const call of toolCalls) {
      const result = await tools.execute(call.name, call.input);
      steps.push({ step, role: 'tool', content: result, toolName: call.name, toolInput: call.input });
      toolResults.push({ type: 'tool_result', tool_use_id: call.id, content: result });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  const lastText = steps.filter((s) => s.role === 'assistant').map((s) => s.content).pop() ?? '';
  return { finalText: lastText, steps, tokens };
}
