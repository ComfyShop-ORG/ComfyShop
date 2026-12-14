import { CopilotKitCore } from '@copilotkit/core';
import { AbstractAgent, EventType, type BaseEvent, type RunAgentInput } from '@ag-ui/client';
import { Observable } from 'rxjs';
import { createRequestId } from '../../../data/request-id';
import { t } from '../../../app/i18n';

export type Line = { id: string; role: 'assistant' | 'user'; text: string };
type Progress = (message: string) => void;
type Execute = (progress: Progress) => Promise<string>;

// 每次发送只创建一个 AG-UI run。会话由调用方拥有，工具消息无需经过 CopilotKit 再调度。
class CanvasRun extends AbstractAgent {
  constructor(
    threadId: string,
    private execute: Execute,
    private controller: AbortController,
  ) {
    super({ agentId: 'tv', threadId });
  }

  run({ threadId, runId }: RunAgentInput) {
    return new Observable<BaseEvent>((sink) => {
      const { signal } = this.controller;
      sink.next({ type: EventType.RUN_STARTED, threadId, runId });
      void this.execute((value) =>
        sink.next({ type: EventType.CUSTOM, name: 'progress', value }),
      ).then(
        (delta) => {
          if (!signal.aborted) {
            const messageId = createRequestId();
            sink.next({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' });
            sink.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta });
            sink.next({ type: EventType.TEXT_MESSAGE_END, messageId });
          }
          sink.next({ type: EventType.RUN_FINISHED, threadId, runId });
          sink.complete();
        },
        (reason: unknown) => sink.error(reason),
      );
    });
  }
}

export async function respond(
  thread: string,
  request: Line,
  controller: AbortController,
  execute: Execute,
  progress: Progress,
): Promise<Line> {
  const agent = new CanvasRun(thread, execute, controller);
  const core = new CopilotKitCore({
    deferInitialConnection: true,
    deferWebMCP: true,
  });
  agent.addMessage({ role: 'user', id: request.id, content: request.text });
  let cause: Error | undefined;
  const subscription = agent.subscribe({
    onCustomEvent: ({ event }) => {
      if (event.name === 'progress' && typeof event.value === 'string') progress(event.value);
    },
    onRunFailed: ({ error }) => {
      cause = error;
    },
  });
  try {
    const result = await core.runAgent({ agent, runId: request.id });
    controller.signal.throwIfAborted();
    const reply = result.newMessages.at(-1);
    if (cause || reply?.role !== 'assistant' || typeof reply.content !== 'string')
      throw cause ?? new Error(t('tv.assistantFailed'));
    return { id: reply.id, role: 'assistant', text: reply.content };
  } finally {
    subscription.unsubscribe();
  }
}
