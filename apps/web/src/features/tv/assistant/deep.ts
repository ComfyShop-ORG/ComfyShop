import { Transcript, sdkInput } from './transcript';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { tool, type ToolRuntime } from '@langchain/core/tools';
import { MemorySaver } from '@langchain/langgraph-checkpoint';
import { createDeepAgent, registerHarnessProfile } from 'deepagents/browser';
import { z } from 'zod';
import { assistantToolNames } from '@comfyshop/api-client';
import type { Turn } from './turn';

// 用 SDK 自身的配置关闭文件与委派。实际工具仍由 FastAPI 声明、校验并按调用 ID 领取。
const modelName = 'comfyshop:tv';
registerHarnessProfile(modelName, {
  generalPurposeSubagent: { enabled: false },
  excludedTools: ['task', 'execute', 'ls', 'glob', 'grep', 'read_file', 'write_file', 'edit_file'],
});

class CanvasModel extends BaseChatModel {
  readonly modelName = modelName;
  constructor(private readonly port: Turn) {
    super({ disableStreaming: true, maxRetries: 0 });
  }
  _llmType() {
    return 'comfyshop';
  }
  bindTools() {
    // 参数声明和模型名称由代理固定，不将框架的内置工具发送给模型。
    return this;
  }
  async _generate(messages: BaseMessage[]) {
    const history = new Transcript();
    for (const message of messages) {
      if (HumanMessage.isInstance(message))
        history.dialogue.push({ role: 'user', text: message.text });
      else if (AIMessage.isInstance(message))
        history.assistant(
          message.text,
          (message.tool_calls ?? []).map(({ id, name, args }) => ({ id, name, input: args })),
        );
      else if (ToolMessage.isInstance(message)) history.result(message.tool_call_id, message.text);
    }
    const { text, calls } = await this.port.predict(history);
    const message = new AIMessage({
      content: text,
      tool_calls: calls.map((call) => ({
        id: call.id,
        name: call.name,
        args: sdkInput(call),
        type: 'tool_call' as const,
      })),
    });
    return { generations: [{ text, message }] };
  }
}

export async function run(turn: Turn) {
  const agent = createDeepAgent({
    model: new CanvasModel(turn),
    // 仅保留本轮图状态。刷新后按产品回执恢复，不能凭内存快照重放外部写入。
    checkpointer: new MemorySaver(),
    tools: assistantToolNames.map((name) =>
      tool((_args, runtime: ToolRuntime) => turn.execute(name, runtime.toolCallId), {
        name,
        description: name,
        schema: z.object({}).passthrough(),
      }),
    ),
  });
  const result = await agent.invoke(
    {
      messages: turn.input.dialogue.map(({ role, text }) =>
        role === 'user' ? new HumanMessage(text) : new AIMessage(text),
      ),
    },
    {
      configurable: { thread_id: turn.id },
      signal: turn.signal,
      recursionLimit: 192,
      durability: turn.preferences.deepSync ? 'sync' : 'async',
    },
  );
  return result.messages.at(-1)?.text ?? '';
}
