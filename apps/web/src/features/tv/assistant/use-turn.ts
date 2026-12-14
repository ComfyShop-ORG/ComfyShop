import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type TvNode } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { useAssetLibraryActions } from '../../assets/asset-queries';
import { useWorkspace } from '../../../app/use-workspace';
import { createRequestId } from '../../../data/request-id';
import { useTvEditor } from '../tv-context';
import { useTvSubmit } from '../use-tv-submit';
import { respond, type Line } from './bridge';
import {
  References,
  contextDigest,
  commitEdit,
  previewEdit,
  verifyProduct,
  type Effect,
} from './canvas';
import { Turn, TurnError, type Decision } from './turn';
import {
  ConversationConflict,
  canStop,
  type useConversations,
  type Checkpoint,
  type Conversation,
  type Plan,
  type Suggestion,
} from './conversations';

type Chats = ReturnType<typeof useConversations>;
type Approval = { effects: Effect[]; layout?: boolean; accept: () => void };
type Question = { question: Decision; reply: (text: string) => void; draft?: string };
export type SkillRequest = {
  skill: NonNullable<Checkpoint['skill']>;
  text: string;
  reference?: string;
  onSent: () => void;
};

export function useTurn(chats: Chats, selection: TvNode[]) {
  const editor = useTvEditor();
  const submit = useTvSubmit();
  const { saveEdited } = useAssetLibraryActions();
  const { api, identityApi } = useWorkspace();
  const { update, active } = chats;
  const { lines, draft, checkpoint } = active;
  const latest = useRef(editor);
  useLayoutEffect(() => {
    latest.current = editor;
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [approval, setApproval] = useState<Approval>();
  const [question, setQuestion] = useState<Question>();
  const [plan, setPlan] = useState<Plan>();
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => controller.current?.abort(), []);
  const get = () => latest.current;
  function stop() {
    if (controller.current) controller.current.abort();
    else if (checkpoint)
      void exclusive(async () => {
        await update({ checkpoint: { ...checkpoint, state: 'stopped', keys: [] } });
      });
  }

  // 锁只保护这一对话里的执行者。写入仍由画布修订号、IndexedDB 版本和服务端请求键校验。
  async function exclusive(action: (current: AbortController) => Promise<void>) {
    if (chats.failure || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setError('');
    setBusy(true);
    setStatus(t('tv.assistantWait'));
    try {
      await chats.exclusive(() => action(current));
    } catch (reason) {
      setError(
        current.signal.aborted
          ? t('tv.assistantStopped')
          : reason instanceof ConversationConflict ||
              reason instanceof TurnError ||
              reason instanceof ApiError
            ? reason.message
            : t('tv.assistantChanged'),
      );
    } finally {
      controller.current = null;
      setApproval(undefined);
      setQuestion(undefined);
      setPlan(undefined);
      setBusy(false);
    }
  }

  const message = question?.draft ?? draft;
  function setDraft(text: string) {
    if (question?.draft !== undefined) setQuestion({ ...question, draft: text });
    else void update({ draft: text });
  }

  async function send(input?: 'resume' | SkillRequest) {
    const request = input === 'resume' ? undefined : input;
    if (request && (controller.current || canStop(active))) return;
    if (question) {
      if (message.trim()) question.reply(message.trim());
      return;
    }
    const interrupted = input === 'resume' ? checkpoint : undefined;
    const text = interrupted ? t('tv.assistantResume') : (request?.text ?? draft.trim());
    if (!text) return;
    const skill = interrupted?.skill ?? request?.skill;
    const savedDraft = input ? draft : '';
    // 表单只发送用户在表单里确认的内容，保留输入框草稿和当前画布选区。
    const ids = interrupted?.selected ?? (request ? [] : selection.map((n) => n.id));
    const refs = new References(editor.graph, ids);
    const user: Line = {
      id: createRequestId(),
      role: 'user',
      text,
    };
    const history: Conversation['lines'] = [...lines, { ...user, refs: ids }];
    const original = interrupted?.user ?? user.id;
    return exclusive(async (current) => {
      let document = await get().flush();
      current.signal.throwIfAborted();
      if (checkpoint) {
        const remote = await get().refresh();
        current.signal.throwIfAborted();
        if (!remote) throw new TurnError(t('tv.assistantUnverified'));
        document = await get().flush();
      }
      const changed =
        !!checkpoint &&
        (checkpoint.selected.some((id) => !document.graph.nodes.some((n) => n.id === id)) ||
          contextDigest(document.graph, checkpoint.context.ids) !== checkpoint.context.digest);
      const authorized = new Set(checkpoint?.keys ?? []);
      // 授权只用于继续未结清的批次。已核实的终态仍保留原键与回执，改稿不重开旧授权。
      function settle(generations: Conversation['generations']) {
        if (
          generations.every(
            (r) =>
              !authorized.has(r.key) ||
              (r.verified && (r.status === 'succeeded' || r.status === 'failed')),
          )
        )
          authorized.clear();
      }
      settle(active.generations);
      if (interrupted) {
        const verified = active.products
          .filter((p) => p.run === original)
          .every((p) => verifyProduct(document.graph, p));
        if (!verified || (changed && !authorized.size) || !lines.some((l) => l.id === original)) {
          throw new TurnError(t('tv.assistantContextChanged'));
        }
      }
      let context = { ids, digest: contextDigest(document.graph, ids) };
      let decided = false;
      const pending = (state: Checkpoint['state']): Checkpoint => ({
        user: original,
        skill,
        selected: ids,
        context,
        keys: state === 'stopped' ? [] : [...authorized],
        state,
        plan: turn.plan,
        goals: turn.goals,
      });
      const turn: Turn = new Turn({
        api,
        identityApi,
        saveEdited,
        submit,
        stop,
        get,
        refs,
        id: user.id,
        signal: current.signal,
        chat: { ...active, lines: [...history] },
        resume: interrupted,
        skill,
        reference: request?.reference,
        confirmChanged: changed,
        changed: setPlan,
        authorized,
        saveRuns: (generations) => {
          settle(generations);
          return update({
            generations,
            checkpoint: pending(current.signal.aborted ? 'stopped' : 'working'),
            lines: history.map((l) =>
              l.id === user.id ? { ...l, effects: [...turn.effects] } : l,
            ),
          });
        },
        saved: async (products, effects) => {
          const latest = await get().flush();
          const tracked = [
            ...new Set([...ids, ...effects.flatMap((e) => e.objects.map((o) => o.id))]),
          ];
          context = { ids: tracked, digest: contextDigest(latest.graph, tracked) };
          return update({
            products,
            checkpoint: pending('working'),
            lines: history.map((l) => (l.id === user.id ? { ...l, effects } : l)),
          });
        },
        approve: (effects, layout) =>
          new Promise<boolean>((resolve) => {
            const cancel = () => resolve(false);
            if (current.signal.aborted) return cancel();
            current.signal.addEventListener('abort', cancel, { once: true });
            setApproval({
              effects,
              layout,
              accept: () => {
                current.signal.removeEventListener('abort', cancel);
                setApproval(undefined);
                turn.metrics.interventions++;
                resolve(true);
              },
            });
          }),
        ask: async (question) => {
          const prompt: Conversation['lines'][number] = {
            id: createRequestId(),
            role: 'assistant',
            text: question.question,
            drafts: turn.drafts,
          };
          if (!(await update({ lines: [...history, prompt], checkpoint: pending('working') })))
            throw new TurnError(t('tv.assistantStorage'));
          current.signal.throwIfAborted();
          const answer = await new Promise<string>((resolve, reject) => {
            const cancel = () => reject(new TurnError(t('tv.assistantStopped')));
            current.signal.addEventListener('abort', cancel, { once: true });
            setQuestion({
              question,
              // 另有未发送的草稿时，单独接收追问的回答。
              draft: savedDraft ? '' : undefined,
              reply: (text) => {
                current.signal.removeEventListener('abort', cancel);
                setQuestion(undefined);
                turn.metrics.interventions++;
                resolve(text);
              },
            });
          });
          turn.drafts = undefined;
          decided = true;
          history.push(prompt, { id: createRequestId(), role: 'user', text: answer });
          if (
            !(await update({
              draft: savedDraft,
              lines: [...history],
              checkpoint: pending('working'),
            }))
          )
            throw new TurnError(t('tv.assistantStorage'));
          return answer;
        },
      });
      setPlan(turn.plan);
      if (
        !(await update({
          lastAttempt: undefined,
          draft: savedDraft,
          lines: [...history],
          checkpoint: pending('working'),
        }))
      )
        return;
      request?.onSent();
      try {
        const reply = await respond(
          active.id,
          user,
          current,
          (progress) => turn.run(progress),
          setStatus,
        );
        const taskRows = turn.taskRows;
        await update({
          checkpoint: turn.unfinishedBatch ? pending('failed') : undefined,
          lines: [
            ...history,
            {
              ...reply,
              text: turn.verifiedReply(reply.text),
              taskRows,
              refs: ids,
              effects: turn.effects,
              metrics: turn.metrics,
              plan: turn.plan,
              drafts: turn.drafts,
            },
          ],
        });
      } catch (reason) {
        const stopped = current.signal.aborted;
        const message = stopped
          ? t('tv.assistantStopped') +
            (turn.hasActiveTasks ? ' ' + t('tv.assistantTaskContinues') : '')
          : reason instanceof ApiError || reason instanceof TurnError
            ? reason.message
            : t('tv.assistantFailed');
        if (
          turn.effects.some((e) => e.op !== 'inspect_sources') ||
          decided ||
          turn.drafts ||
          request ||
          interrupted ||
          authorized.size ||
          checkpoint?.keys.length
        ) {
          if (stopped || (reason instanceof ApiError && [401, 403, 404].includes(reason.status)))
            authorized.clear();
          await update({
            checkpoint: pending(stopped ? 'stopped' : 'failed'),
            lines: [
              ...history,
              {
                id: createRequestId(),
                role: 'assistant',
                text: message,
                refs: ids,
                interrupted: true,
                taskRows: turn.taskRows,
                effects: turn.effects,
                metrics: turn.metrics,
                plan: turn.plan,
                drafts: turn.drafts,
              },
            ],
          });
        } else {
          await update({ lines, draft, checkpoint, lastAttempt: turn.metrics });
          setError(message);
        }
      }
    });
  }

  function addDrafts(line: Conversation['lines'][number], items: Suggestion[]) {
    if (active.preferences.approval === 'read' || canStop(active)) return;
    return exclusive(async (current) => {
      const before = (await get().flush()).graph;
      const refs = new References(before, []);
      const changes = previewEdit(
        before,
        {
          tool: 'edit_canvas',
          relation: 'variant',
          expected: [],
          commands: items.map((item) => ({
            op: 'add',
            slot: 'text',
            kind: 'text',
            source: item.source ? refs.ref(item.source) : null,
            ref: -item.index,
            index: item.index,
            text: item.text,
            name: item.name,
          })),
        },
        refs,
        active.products,
        line.id,
        get(),
      );
      if (!(await update({ lines: [...lines] }))) return;
      if (
        await commitEdit(get, before, changes, Symbol(), current.signal, () =>
          Promise.resolve(true),
        )
      ) {
        await update({
          products: changes.products,
          lines: lines.map((item) =>
            item.id === line.id
              ? { ...item, effects: [...(item.effects ?? []), ...changes.effects] }
              : item,
          ),
        });
      }
    });
  }
  return {
    busy,
    status,
    plan,
    question,
    approval,
    error,
    setError,
    draft: message,
    setDraft,
    send,
    stop,
    addDrafts,
  };
}
