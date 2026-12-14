import { Transcript, sdkInput } from './transcript';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { isStepCount, jsonSchema, tool, ToolLoopAgent } from 'ai';
import { assistantToolNames } from '@comfyshop/api-client';
import { TurnError, type Turn } from './turn';
import { t } from '../../../app/i18n';

export async function run(turn: Turn) {
  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'comfyshop',
    modelId: 'tv',
    supportedUrls: {},
    doStream: () => Promise.reject(new Error('Non-streaming model')),
    async doGenerate({ prompt }) {
      const history = new Transcript();
      for (const message of prompt) {
        if (message.role === 'user' || message.role === 'assistant') {
          const text = message.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
          if (message.role === 'user') history.dialogue.push({ role: 'user', text });
          else
            history.assistant(
              text,
              message.content.flatMap((p) =>
                p.type === 'tool-call'
                  ? [{ id: p.toolCallId, name: p.toolName, input: p.input }]
                  : [],
              ),
            );
        } else if (message.role === 'tool') {
          for (const p of message.content)
            if (p.type === 'tool-result' && p.output.type === 'text')
              history.result(p.toolCallId, p.output.value);
        }
      }
      const { calls, text, inputTokens, outputTokens } = await turn.predict(history);
      return {
        content: [
          ...(text ? [{ type: 'text' as const, text }] : []),
          ...calls.map((call) => ({
            type: 'tool-call' as const,
            toolCallId: call.id,
            toolName: call.name,
            input: JSON.stringify(sdkInput(call)),
          })),
        ],
        finishReason: { unified: calls.length ? 'tool-calls' : 'stop', raw: undefined },
        usage: {
          inputTokens: {
            total: inputTokens ?? undefined,
            cacheRead: undefined,
            cacheWrite: undefined,
            noCache: undefined,
          },
          outputTokens: { total: outputTokens ?? undefined, text: undefined, reasoning: undefined },
        },
        warnings: [],
      };
    },
  };
  const agent = new ToolLoopAgent({
    model,
    maxRetries: 0,
    stopWhen: isStepCount(turn.preferences.aiSteps),
    tools: Object.fromEntries(
      assistantToolNames.map((name) => [
        name,
        tool({
          inputSchema: jsonSchema<Record<string, unknown>>({ type: 'object' }),
          execute: (_input, { toolCallId }) => turn.execute(name, toolCallId),
        }),
      ]),
    ),
  });
  const result = await agent.generate({
    messages: turn.input.dialogue.map(({ role, text }) => ({ role, content: text })),
    abortSignal: turn.signal,
  });
  if (result.finishReason === 'tool-calls' && result.steps.length >= turn.preferences.aiSteps)
    throw new TurnError(t('tv.assistantBudget'));
  return result.text;
}
