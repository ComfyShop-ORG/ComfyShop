import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Button, Checkbox } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { locale } from '../../app/language';
import { activePollMs } from '../../app/task-queries';
import { useWorkspace } from '../../app/use-workspace';
import { projectsPath, workspaceKey, workspacePath } from '../../app/workspace-scope';
import type { WorkspaceTarget } from '../../app/workspace-scope';
import {
  CollectionStatus,
  EmptyState,
  PaginatedListFeedback,
} from '../../components/collection-status';
import { PickerDialog } from '../../components/picker-dialog';
import { RetryExecutionsButton } from '../../components/task-queue-actions';
import { TaskState } from '../../components/task-state';
import { useAction } from '../../components/use-action';
import { isTaskActive } from '../../domain/types';
import type { ReplayAction } from '../../domain/types';

export function projectBatchKey(
  userId: string | null,
  scope: WorkspaceTarget | undefined,
  projectId: string,
) {
  return ['project-batches', userId, ...workspaceKey(scope), projectId] as const;
}

export function ProjectBatches({
  projectId,
  archived,
  onReplay,
}: {
  projectId: string;
  archived: boolean;
  onReplay: ReplayAction;
}) {
  const title = t('projectBatch.history');
  return (
    <PickerDialog title={title} className="project-batch-dialog" trigger={<Button>{title}</Button>}>
      {(_, close) => (
        <ProjectBatchHistory
          projectId={projectId}
          archived={archived}
          onFollow={close}
          onReplay={onReplay}
        />
      )}
    </PickerDialog>
  );
}

function ProjectBatchHistory({
  projectId,
  archived,
  onFollow,
  onReplay,
}: {
  projectId: string;
  archived: boolean;
  onFollow: () => void;
  onReplay: ReplayAction;
}) {
  const { api, state, workspaceScope } = useWorkspace();
  const [selected, setSelected] = useState<string>();
  const history = useInfiniteQuery({
    queryKey: projectBatchKey(state.userId, workspaceScope, projectId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.projectBatches(projectId, { cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const batches = history.data?.pages.flatMap((page) => page.items) ?? [];

  return selected ? (
    <div className="project-batch-content">
      <div className="project-batch-tools">
        <Button onClick={() => setSelected(undefined)}>{t('projectBatch.back')}</Button>
      </div>
      <ProjectBatchProgress
        projectId={projectId}
        batchId={selected}
        archived={archived}
        onFollow={onFollow}
        onReplay={onReplay}
      />
    </div>
  ) : (
    <PaginatedListFeedback query={history}>
      {batches.length ? (
        <ul className="project-batch-list" aria-label={t('projectBatch.history')}>
          {batches.map((batch) => (
            <li key={batch.id} className="project-batch-row">
              <div className="project-batch-name">
                <strong>{batch.workflowName}</strong>
                <time dateTime={new Date(batch.created).toISOString()} className="form-hint">
                  {new Date(batch.created).toLocaleString(locale)}
                </time>
              </div>
              <span className="form-hint">{t('projectBatch.rowCount', batch.rowCount)}</span>
              <Button size="small" onClick={() => setSelected(batch.id)}>
                {t('projectBatch.progress')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        history.isSuccess && <EmptyState label={t('projectBatch.emptyHistory')} />
      )}
    </PaginatedListFeedback>
  );
}

export function ProjectBatchProgress({
  projectId,
  batchId,
  archived = false,
  onFollow,
  onReplay,
}: {
  projectId: string;
  batchId: string;
  archived?: boolean;
  onFollow: () => void;
  onReplay?: ReplayAction;
}) {
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const selectionToggle = useRef<HTMLButtonElement>(null);
  const rework = useAction();
  const canRework = !!onReplay && canEditWorkspace && !archived;
  const query = useQuery({
    queryKey: [...projectBatchKey(state.userId, workspaceScope, projectId), batchId],
    queryFn: ({ signal }) => api.projectBatch(projectId, batchId, signal),
    refetchInterval: ({ state }) => {
      const rows = state.data?.rows ?? [];
      if (
        rows.some(
          ({ task, reworks }) =>
            isTaskActive(task?.status) || reworks.some((attempt) => isTaskActive(attempt.status)),
        )
      )
        return activePollMs;
      return rows.some(({ task }) => task?.status === 'failed' || task?.status === 'cancelled')
        ? 10_000
        : false;
    },
  });
  if (!query.data) {
    return query.isPending ? (
      <p className="form-hint" role="status">
        {t('common.loading')}
      </p>
    ) : (
      <CollectionStatus
        pending={false}
        error={query.error}
        empty={false}
        label=""
        retry={query.refetch}
      />
    );
  }
  const { workflowName, rowCount, rows } = query.data;
  const choices = canRework
    ? rows.filter(({ task }) => task?.executionId && !isTaskActive(task.status))
    : [];
  const selectedRows = choices.filter(({ position }) => selected?.has(position));

  function openRework(executionId: string, source: HTMLElement, position?: number) {
    void rework.run(async () => {
      const replay = await api.replayExecution(executionId);
      if (position !== undefined) {
        setSelected((prior) => new Set([...(prior ?? [])].filter((item) => item !== position)));
      }
      // 批次留在表单下方，返回时可以继续处理剩余的选中行。
      onReplay?.({ ...replay, projectId }, source);
    });
  }

  function taskLink(taskId: string) {
    return (
      <Button asChild size="small" variant="ghost">
        <Link
          to={`${workspacePath(workspaceScope, 'tasks')}?${new URLSearchParams({ task: taskId })}`}
          onClick={onFollow}
        >
          {t('taskDetails.taskDetails')}
        </Link>
      </Button>
    );
  }

  return (
    <div className="project-batch-content">
      <div className="project-batch-tools">
        <strong>{workflowName}</strong>
        <span className="form-hint">{t('projectBatch.rowCount', rowCount)}</span>
        <Button asChild size="small">
          <Link
            to={`${projectsPath(workspaceScope, projectId)}?${new URLSearchParams({ tab: 'results', delivery: '1', batch: batchId })}`}
            onClick={onFollow}
          >
            {t('projectDelivery.viewBatch')}
          </Link>
        </Button>
        {choices.length > 1 && (
          <Button
            ref={selectionToggle}
            size="small"
            aria-pressed={!!selected}
            disabled={rework.busy}
            onClick={() => setSelected(selected ? null : new Set())}
          >
            {t(selected ? 'projectBatch.stopSelecting' : 'projectBatch.selectReworkRows')}
          </Button>
        )}
        {selected && (
          <Button
            size="small"
            variant="primary"
            disabled={!selectedRows.length || rework.busy}
            onClick={(event) => {
              const next = selectedRows[0];
              if (next?.task?.executionId)
                openRework(
                  next.task.executionId,
                  selectionToggle.current ?? event.currentTarget,
                  next.position,
                );
            }}
          >
            {t('projectBatch.reworkSelected', selectedRows.length)}
          </Button>
        )}
      </div>
      {rework.error && (
        <p role="alert" className="form-error">
          {rework.error}
        </p>
      )}
      {query.error && (
        <CollectionStatus
          pending={false}
          error={query.error}
          empty={false}
          label=""
          retry={query.refetch}
        />
      )}
      <ol className="project-batch-list" aria-label={t('projectBatch.progress')}>
        {rows.map(({ position, label, task, reworks }) => {
          const executionId = canRework && !isTaskActive(task?.status) ? task?.executionId : null;
          return (
            <li className="project-batch-row" key={position}>
              {selected && executionId ? (
                <label className="project-batch-name project-batch-selection">
                  <Checkbox
                    aria-label={t('projectBatch.selectRow', label)}
                    checked={selected.has(position)}
                    disabled={rework.busy}
                    onCheckedChange={(checked) => {
                      const next = new Set(selected);
                      if (checked) next.add(position);
                      else next.delete(position);
                      setSelected(next);
                    }}
                  />
                  <strong>{label}</strong>
                </label>
              ) : (
                <strong className="project-batch-name">{label}</strong>
              )}
              {task ? (
                <>
                  <TaskState task={task} />
                  <div className="project-batch-row-actions">
                    {task.retryable && !archived && (
                      <RetryExecutionsButton
                        taskId={task.id}
                        machineId={task.machineId}
                        service={task.service}
                        indices={[0]}
                      />
                    )}
                    {executionId && !selected && (
                      <Button
                        size="small"
                        disabled={rework.busy}
                        onClick={(event) => openRework(executionId, event.currentTarget)}
                      >
                        {t('projectBatch.rework')}
                      </Button>
                    )}
                    {taskLink(task.id)}
                  </div>
                </>
              ) : (
                <span className="form-hint">{t('projectBatch.deletedTask')}</span>
              )}
              {reworks.length > 0 && (
                <ul
                  className="project-batch-reworks"
                  aria-label={t('projectBatch.reworkHistory', label)}
                >
                  {reworks.map((attempt, index) => (
                    <li className="project-batch-tools" key={attempt.id}>
                      <span className="form-hint">{t('projectBatch.reworkNumber', index + 1)}</span>
                      <TaskState task={attempt} />
                      {taskLink(attempt.id)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
