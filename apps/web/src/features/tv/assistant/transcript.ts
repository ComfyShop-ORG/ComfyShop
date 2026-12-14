import type { JsonObject } from '@earendil-works/pi-ai';
import { assistantToolNames, type AssistantInput } from '@comfyshop/api-client';
import type { Conversation } from './conversations';

type Rounds = NonNullable<AssistantInput['rounds']>;
type Entry = Rounds[number][number];

// 只在交给引擎前按接口预算选择最近的完整消息。更早的原文由 recall_dialogue 按需读取。
export function conversationInput({ lines }: Conversation) {
  const dialogue: AssistantInput['dialogue'] = [];
  const long: number[] = [];
  let recentFrom = lines.length;
  let remaining = 96000;
  for (let i = lines.length - 1; i >= 0 && dialogue.length < 24; i--) {
    const line = lines[i];
    if (line.interrupted) continue;
    const text = [
      line.text,
      ...(line.taskRows ?? []).map((r) => r.name + ' · ' + r.status),
      ...(line.drafts ?? []).map((d) => d.name + '\n' + d.text),
    ].join('\n');
    if (!text.trim()) continue;
    if (text.length > 32768) {
      long.push(i + 1);
      continue;
    }
    if (text.length > remaining) break;
    recentFrom = i + 1;
    remaining -= text.length;
    dialogue.unshift({ role: line.role, text });
  }
  return { dialogue, history: { messages: lines.length - 1, recentFrom, long } };
}

// 每次请求从 SDK 本次提供的消息转换，不持有跨步副本。调用按原顺序发给模型，回执按 ID 配对。
export class Transcript {
  readonly dialogue: AssistantInput['dialogue'] = [];
  readonly rounds: Rounds = [];
  private readonly calls = new Map<string, Entry>();

  assistant(text: string, calls: { id?: string; name: string; input: unknown }[]) {
    if (!calls.length) {
      if (text) this.dialogue.push({ role: 'assistant', text });
      return;
    }
    const group = calls.map(({ id, name, input }, index) => {
      const tool = assistantToolNames.find((candidate) => candidate === name);
      if (!id || !tool || this.calls.has(id)) throw new Error('Invalid SDK call');
      const entry: Entry = {
        id,
        name: tool,
        arguments: JSON.stringify(input),
        result: '',
        ...(index === 0 && text ? { text } : {}),
      };
      this.calls.set(id, entry);
      return entry;
    });
    this.rounds.push(group);
  }

  result(id: string, value: string) {
    const entry = this.calls.get(id);
    if (!entry || entry.result || !value) throw new Error('Invalid SDK receipt');
    entry.result = value;
  }
}

// 保留模型原参数，避免把服务端补全的默认值和内部 tool 字段误作模型输入。
// 参数无效时仍允许 SDK 将工具的结构化校验错误送回模型。
export function sdkInput(call: { arguments: string; payload: unknown }): JsonObject {
  if (!call.payload) return { invalidArguments: call.arguments };
  return JSON.parse(call.arguments) as JsonObject;
}
