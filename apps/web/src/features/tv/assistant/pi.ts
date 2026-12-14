import { Transcript, sdkInput } from './transcript';
import { runAgentLoop, type StreamFn } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { t } from '../../../app/i18n';
import { assistantToolNames } from '@comfyshop/api-client';
import { independentRead, TurnError, type Turn } from './turn';

export async function run(turn: Turn) {
  const rates = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const model = {
    id: 'tv',
    provider: 'comfyshop',
    name: 'TV',
    api: 'comfyshop',
    baseUrl: '',
    input: ['text', 'image'] as ('text' | 'image')[],
    reasoning: turn.preferences.thinking !== 'off',
    contextWindow: 0,
    maxTokens: 8192,
    cost: rates,
  };
  function assistant(text: string, input = 0, output = 0): AssistantMessage {
    return {
      role: 'assistant',
      provider: model.provider,
      api: model.api,
      model: model.id,
      content: text ? [{ type: 'text', text }] : [],
      stopReason: 'stop',
      timestamp: Date.now(),
      usage: {
        input,
        output,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + output,
        cost: rates,
      },
    };
  }
  // Pi 的流可以只发最终事件。请求地址、用量与模型选择均以站内代理为准。
  const stream: StreamFn = async (_model, context) => {
    const response = createAssistantMessageEventStream();
    const history = new Transcript();
    for (const item of context.messages) {
      if (item.role === 'system') continue;
      const text =
        typeof item.content === 'string'
          ? item.content
          : item.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
      if (item.role === 'user') history.dialogue.push({ role: 'user', text });
      else if (item.role === 'toolResult') history.result(item.toolCallId, text);
      else
        history.assistant(
          text,
          item.content.flatMap((p) =>
            p.type === 'toolCall' ? [{ id: p.id, name: p.name, input: p.arguments }] : [],
          ),
        );
    }
    const { calls, text, inputTokens, outputTokens } = await turn.predict(history);
    const message = assistant(text, inputTokens ?? 0, outputTokens ?? 0);
    if (calls.length) message.stopReason = 'toolUse';
    for (const call of calls)
      message.content.push({
        type: 'toolCall',
        id: call.id,
        name: call.name,
        arguments: sdkInput(call),
      });
    response.push({ type: 'done', reason: calls.length ? 'toolUse' : 'stop', message });
    return response;
  };
  const result = await runAgentLoop(
    turn.input.dialogue.map(({ role, text }) =>
      role === 'assistant' ? assistant(text) : { role, content: text, timestamp: Date.now() },
    ),
    {
      messages: [],
      tools: assistantToolNames.map((name) => ({
        name,
        label: name,
        executionMode:
          turn.preferences.piParallel && independentRead(name) ? 'parallel' : 'sequential',
        description: name,
        parameters: { type: 'object', additionalProperties: true },
        execute: async (id: string) => ({
          content: [{ type: 'text', text: await turn.execute(name, id) }],
          details: undefined,
        }),
      })),
    },
    {
      model,
      convertToLlm: (messages) => messages,
      finishTurn: ({ toolResults }) =>
        toolResults.length && turn.metrics.requests >= 64 ? { action: 'end' } : undefined,
    },
    () => {},
    turn.signal,
    stream,
  );
  const last = result.at(-1);
  if (last?.role === 'toolResult' && !turn.signal.aborted)
    throw new TurnError(t('tv.assistantBudget'));
  return last?.role === 'assistant'
    ? last.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
    : '';
}
