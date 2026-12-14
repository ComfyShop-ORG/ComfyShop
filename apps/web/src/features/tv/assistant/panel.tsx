import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  blank,
  canStop,
  readHistory,
  useConversations,
  type Conversation,
  type Plan,
  type Suggestion,
} from './conversations';
import { ChatMenu, ChatSettings, RequestSettings } from './chat-menu';
import { tvKey } from '../tv-queries';
import {
  CheckIcon,
  DotFilledIcon,
  CircleIcon,
  ArrowUpIcon,
  PlusIcon,
  StopIcon,
} from '@radix-ui/react-icons';
import type { TvNode } from '@comfyshop/api-client';
import { Button, FieldHelp, IconButton, TextArea } from '@comfyshop/ui';
import Markdown, { type Components } from 'react-markdown';
import gfm from 'remark-gfm';
import { t } from '../../../app/i18n';
import { useWorkspace } from '../../../app/use-workspace';
import { useTvEditor } from '../tv-context';
import { kindLabel, materialFor } from '../tv-graph';
import { SelectionReferences } from '../tv-reference-strip';
import { verifyProduct, type Effect } from './canvas';
import { useTurn, type SkillRequest } from './use-turn';
import { runLabel } from './generation';
import { AssistantFrame, type AssistantFrameProps } from './frame';
import '../../../styles/tv-assistant.css';

export type AssistantComposer = {
  send?: (request: SkillRequest) => Promise<void>;
  error?: string;
};

type ChatActions = {
  selection: TvNode[];
  remove: (id: string) => void;
  locate: (id: string) => void;
  compose?: (assistant: AssistantComposer) => ReactNode;
};

type Props = ChatActions & AssistantFrameProps;

const plugins = [gfm];
const markdown: Components = {
  img: ({ alt }) => alt,
  a: ({ href, children }) =>
    href && URL.canParse(href) && ['http:', 'https:'].includes(new URL(href).protocol) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      children
    ),
  table: ({ node, children }) => {
    const body = node?.children.find(
      (child) => child.type === 'element' && child.tagName === 'tbody',
    );
    const count =
      body?.type === 'element'
        ? body.children.filter((child) => child.type === 'element').length
        : 0;
    const table = (
      <div className="assistant-table">
        <table>{children}</table>
      </div>
    );
    return count > 5 ? (
      <details>
        <summary>{t('tv.assistantTable', count)}</summary>
        {table}
      </details>
    ) : (
      table
    );
  },
};

function Activity({ effects }: { effects: Effect[] }) {
  const labels: Record<string, Parameters<typeof t>[0]> = {
    add: 'tv.addNode',
    bind: 'tv.assistantBind',
    submit: 'tv.assistantSubmit',
    edit_sequence: 'tv.sequence.timeline',
    export_sequence: 'tv.sequence.export',
    check_tasks: 'tv.assistantCheckTasks',
    inspect_sources: 'tv.assistantSources',
    quote: 'runForm.costMediaNotice',
    change: 'tv.edit',
    move: 'tv.assistantMove',
    connect: 'tv.assistantLink',
    disconnect: 'tv.deleteEdge',
    group: 'tv.group',
    ungroup: 'tv.ungroup',
    arrange: 'tv.arrangeNodes',
    align: 'tv.align',
    remove: 'tv.deleteNode',
  };
  const actions = new Map<string, Map<string, string>>();
  for (const e of effects) {
    const items = actions.get(e.op) ?? new Map<string, string>();
    for (const target of e.objects) items.set(target.id, target.name);
    actions.set(e.op, items);
  }
  return (
    <ul>
      {Array.from(actions, ([op, items]) => (
        <li key={op}>
          {t(labels[op])} · {[...items.values()].join('、')}
        </li>
      ))}
    </ul>
  );
}

function FilmDownloads({ effects, chat }: { effects: Effect[]; chat: Conversation }) {
  const { graph, data } = useTvEditor();
  const films = new Map(
    effects
      .filter((e) => e.op === 'export_sequence')
      .flatMap((e) =>
        e.objects.map(
          (item) =>
            [e.video ?? chat.products.find((p) => p.id === item.id)?.render?.asset, item] as const,
        ),
      ),
  );
  return Array.from(films, ([video, { id, name }]) => {
    const node = graph.nodes.find((n) => n.id === id);
    const material = node && materialFor(node, data);
    const item = material && 'item' in material ? material.item : undefined;
    if (!item || item.id !== video || !item.media.video) return null;
    return (
      <p key={video}>
        <a href={item.media.video} download={item.filename}>
          {t('tv.sequence.download')}
        </a>{' '}
        · {name}
      </p>
    );
  });
}

function Steps({ plan }: { plan: Plan }) {
  return (
    <ol className="assistant-plan" aria-label={t('tv.assistantPlan')}>
      {[...plan.done, ...plan.remaining].map((label, i) => {
        const Icon =
          i < plan.done.length ? CheckIcon : i === plan.done.length ? DotFilledIcon : CircleIcon;
        return (
          <li key={i} aria-current={i === plan.done.length ? 'step' : undefined}>
            <Icon aria-hidden="true" />
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function Drafts({
  line,
  chat,
  busy,
  add,
}: {
  line: Conversation['lines'][number];
  chat: Conversation;
  busy: boolean;
  add: (items: Suggestion[]) => void;
}) {
  const { graph } = useTvEditor();
  const drafts = line.drafts ?? [];
  const missing = drafts.filter(
    (item) =>
      !chat.products.some(
        (p) => p.run === line.id && p.index === item.index && verifyProduct(graph, p),
      ),
  );
  return (
    <details key={String(!!missing.length)} className="assistant-drafts" open={!!missing.length}>
      <summary>{t('tv.assistantDrafts', drafts.length)}</summary>
      {drafts.map((d) => (
        <section key={d.index}>
          <div>
            <strong>{d.name}</strong>
            {missing.includes(d) ? (
              <Button size="small" disabled={busy} onClick={() => add([d])}>
                {t('tv.placeResource')}
              </Button>
            ) : (
              <span>{t('tv.assistantAdded')}</span>
            )}
          </div>
          <p>{d.text}</p>
        </section>
      ))}
      {missing.length > 1 && (
        <Button disabled={busy} onClick={() => add(missing)}>
          {t('tv.assistantAll')}
        </Button>
      )}
    </details>
  );
}

export default function Panel(props: Props) {
  const { state, workspaceScope } = useWorkspace();
  const { data } = useTvEditor();
  const key = [...tvKey(state.userId, workspaceScope), data.id, 'assistant'];
  const scope = JSON.stringify(key);
  const history = useQuery({
    queryKey: key,
    queryFn: () => readHistory(scope),
    enabled: !!state.userId,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  if (!history.data) {
    const frame = (
      <AssistantFrame {...props} headingRef={history.isError ? props.headingRef : undefined}>
        {history.isError ? (
          <div role="alert">
            {t('tv.assistantStorage')}
            <Button onClick={() => void history.refetch()}>{t('app.retry')}</Button>
          </div>
        ) : undefined}
      </AssistantFrame>
    );
    return (
      <>
        {frame}
        {history.isError && props.compose?.({ error: t('tv.assistantStorage') })}
      </>
    );
  }
  return <Chat key={scope} {...props} initial={history.data} />;
}

function Chat({
  selection,
  remove,
  locate,
  compose,
  initial,
  ...frame
}: Props & { initial: Awaited<ReturnType<typeof readHistory>> }) {
  const editor = useTvEditor();
  const chats = useConversations(initial);
  const { checkpoint, lines, preferences, engine } = chats.active;
  const {
    busy,
    status,
    plan,
    question,
    approval,
    error,
    setError,
    draft,
    setDraft,
    send,
    stop,
    addDrafts,
  } = useTurn(chats, selection);
  const locked = busy || canStop(chats.active);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lines, busy, error, approval, status, plan, question]);

  const panel = (
    <AssistantFrame
      {...frame}
      busy={busy}
      title={
        <>
          <ChatMenu
            chats={chats}
            disabled={busy}
            choose={(chat: Conversation) => {
              setError('');
              void chats.activate(chat);
            }}
          />
          <FieldHelp
            label={t('common.fieldHelp', t('tv.assistant'))}
            help={t('tv.assistantNotice')}
          />
        </>
      }
      actions={
        <IconButton
          label={t('tv.assistantNew')}
          disabled={busy}
          onClick={() => {
            void chats.activate(blank(chats.active.scope, engine), true);
            setError('');
            input.current?.focus();
          }}
        >
          <PlusIcon />
        </IconButton>
      }
    >
      <div role="log" ref={log} aria-live="polite">
        {lines.map((line) =>
          line.role === 'user' ? (
            <p key={line.id} data-role="user">
              {line.text}
            </p>
          ) : (
            <div key={line.id} data-role="assistant">
              {(!!line.effects?.length || line.plan || line.metrics) && (
                <details>
                  <summary>
                    {t(
                      line.effects?.length || line.plan
                        ? 'tv.assistantReceipt'
                        : 'tv.assistantTurnDetails',
                    )}
                  </summary>
                  {line.plan && <Steps plan={line.plan} />}
                  {!!line.effects?.length && <Activity effects={line.effects} />}
                  {line.metrics && <RequestSettings metrics={line.metrics} />}
                  {line.metrics && (
                    <span className="form-hint">
                      {t('tv.assistantElapsed', (line.metrics.duration / 1000).toFixed(1))}
                      {' · ' + t('tv.assistantRequests', line.metrics.requests)}
                      {line.metrics.input != null &&
                        line.metrics.output != null &&
                        ' · ' +
                          t(
                            'tv.assistantTokens',
                            line.metrics.input.toLocaleString(),
                            line.metrics.output.toLocaleString(),
                          )}
                      {line.metrics.reasoning != null &&
                        ' · ' + t('tv.assistantReasoning', line.metrics.reasoning.toLocaleString())}
                      {line.metrics.requests > 0 &&
                        line.metrics.preferences &&
                        line.metrics.preferences.thinking !== 'off' &&
                        line.metrics.reasoning == null &&
                        ' · ' + t('tv.assistantUnreportedReasoning')}
                      {line.metrics.cached != null &&
                        ' · ' + t('tv.assistantCached', line.metrics.cached.toLocaleString())}
                    </span>
                  )}
                </details>
              )}
              {line.text && (
                <Markdown components={markdown} remarkPlugins={plugins} skipHtml>
                  {line.text}
                </Markdown>
              )}
              {!!line.taskRows?.length && (
                <p>
                  {line.taskRows.map((row, i) => (
                    <span key={i}>
                      {i > 0 && <br />}
                      {row.name} · {row.status}
                    </span>
                  ))}
                </p>
              )}
              {line.effects?.some((e) => e.op === 'export_sequence') && (
                <FilmDownloads effects={line.effects} chat={chats.active} />
              )}
              {line.drafts && (
                <Drafts
                  line={line}
                  chat={chats.active}
                  busy={locked || preferences.approval === 'read'}
                  add={(items) => void addDrafts(line, items)}
                />
              )}
            </div>
          ),
        )}
        {busy && plan && <Steps plan={plan} />}
        {!busy && checkpoint && (
          <section className="assistant-resume">
            {checkpoint.state === 'working' && <p>{t('tv.assistantInterrupted')}</p>}
            {checkpoint.plan && <Steps plan={checkpoint.plan} />}
            {checkpoint.state === 'working' &&
              chats.active.generations
                .filter((run) => checkpoint.keys.includes(run.key))
                .map((run) => (
                  <p key={run.key}>
                    {editor.graph.nodes.find((n) => n.id === run.node)?.name ?? t('tv.notFound')} ·{' '}
                    {runLabel(run, editor.data)}
                  </p>
                ))}
            <Button disabled={!editor.editable} onClick={() => void send('resume')}>
              {t('tv.assistantResume')}
            </Button>
            {!!checkpoint.selected.length && (
              <span className="form-hint">
                {checkpoint.selected
                  .map((id) => editor.graph.nodes.find((n) => n.id === id))
                  .map((n) => n?.name ?? (n ? kindLabel(n.kind) : t('tv.notFound')))
                  .join('、')}
              </span>
            )}
          </section>
        )}
        {question ? (
          <section className="assistant-options">
            {question.question.options.map((option, i) => (
              <Button key={option.label} onClick={() => question.reply(option.label)}>
                <strong>
                  {option.label}
                  {i === 0 && ' · ' + t('tv.assistantRecommended')}
                </strong>
                <span>{option.reason}</span>
              </Button>
            ))}
          </section>
        ) : approval ? (
          <section aria-label={t('tv.assistantReview')}>
            {approval.effects[0]?.op === 'submit' && (
              <strong>{t('tv.assistantConfirmTasks', approval.effects[0].objects.length)}</strong>
            )}
            <Activity effects={approval.effects} />
            {approval.layout && <span className="form-hint">{t('tv.assistantLayoutScope')}</span>}
            <div className="tv-action-row">
              <Button variant="primary" onClick={approval.accept}>
                {t('tv.assistantExecute')}
              </Button>
              <Button onClick={stop}>{t('deleteButton.cancel')}</Button>
            </div>
          </section>
        ) : (
          busy && <span role="status">{status}</span>
        )}
        {chats.failure && (
          <span role="alert" className="form-error">
            {chats.failure}
          </span>
        )}
        {error && (
          <span role="alert" className="form-error">
            {error}
          </span>
        )}
      </div>
      <footer>
        <SelectionReferences
          selection={selection}
          onLocate={locate}
          onRemove={(id) => {
            remove(id);
            input.current?.focus({ preventScroll: true });
          }}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <TextArea
            ref={input}
            aria-label={t('tv.assistantInput')}
            rows={3}
            maxLength={4000}
            placeholder={t(question ? 'tv.assistantReply' : 'tv.assistantInput')}
            value={draft}
            readOnly={busy && !question}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <ChatSettings chats={chats} disabled={locked} />
          {locked && (
            <IconButton key="stop" type="button" label={t('taskState.stop')} onClick={stop}>
              <StopIcon />
            </IconButton>
          )}
          {(!busy || question) && (
            <IconButton
              key="send"
              type="submit"
              variant="primary"
              disabled={!!chats.failure || !draft.trim()}
              label={t('tv.assistantSend')}
            >
              <ArrowUpIcon />
            </IconButton>
          )}
        </form>
      </footer>
    </AssistantFrame>
  );
  return (
    <>
      {panel}
      {compose?.({
        send: locked || chats.failure ? undefined : send,
        error: chats.failure || (locked ? t('tv.assistantInProgress') : error),
      })}
    </>
  );
}
