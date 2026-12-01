import { useId, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Input } from '@comfyshop/ui';
import type { ProjectPreset, ProjectPresetCreate } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { EmptyState, PaginatedListFeedback } from '../../components/collection-status';
import { DeleteButton } from '../../components/delete-button';
import { PickerDialog } from '../../components/picker-dialog';
import { useAction } from '../../components/use-action';

export function ProjectPresetControls({
  projectId,
  body,
  disabled,
  onApply,
  onDelete,
}: {
  projectId: string;
  body: Omit<ProjectPresetCreate, 'name'>;
  disabled: boolean;
  onApply: (preset: ProjectPreset) => void;
  onDelete: (preset: ProjectPreset) => void;
}) {
  const title = t('projectPreset.title');
  return (
    <PickerDialog
      title={title}
      className="project-batch-dialog"
      trigger={
        <Button size="small" disabled={disabled}>
          {title}
        </Button>
      }
    >
      {(_, close) => (
        <PresetList
          projectId={projectId}
          body={body}
          onApply={(preset) => {
            onApply(preset);
            close();
          }}
          onDelete={onDelete}
        />
      )}
    </PickerDialog>
  );
}

function PresetList({
  projectId,
  body,
  onApply,
  onDelete,
}: {
  projectId: string;
  body: Omit<ProjectPresetCreate, 'name'>;
  onApply: (preset: ProjectPreset) => void;
  onDelete: (preset: ProjectPreset) => void;
}) {
  const { api, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const [name, setName] = useState('');
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const action = useAction();
  const queryKey = [
    'project-presets',
    state.userId,
    ...workspaceKey(workspaceScope),
    projectId,
    body.workflowId,
  ];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.projectPresets(projectId, { workflow_id: body.workflowId, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const records = query.data?.pages.flatMap((page) => page.items) ?? [];
  const hasValues = Object.keys(body.inputValues).length > 0;
  return (
    <div className="project-batch-content">
      {hasValues && (
        <form
          className="project-batch-tools"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) return;
            void action.run(async () => {
              await api.saveProjectPreset(projectId, { ...body, name: name.trim() });
              setName('');
              await queries.invalidateQueries({ queryKey });
            });
          }}
        >
          <Field label={t('projectPreset.name')} htmlFor={nameId}>
            <Input
              id={nameId}
              ref={nameInput}
              value={name}
              maxLength={80}
              disabled={action.busy}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button type="submit" disabled={!name.trim() || action.busy}>
            {t('projectPreset.save')}
          </Button>
          {action.error && (
            <p className="form-error" role="alert">
              {action.error}
            </p>
          )}
        </form>
      )}
      <PaginatedListFeedback query={query}>
        {records.length ? (
          <ul className="project-batch-list" aria-label={t('projectPreset.title')}>
            {records.map((preset) => (
              <li className="project-batch-row" key={preset.id}>
                <strong className="project-batch-name">{preset.name}</strong>
                <span className="form-hint">v{preset.workflowVersion}</span>
                <div className="project-batch-row-actions">
                  <Button
                    size="small"
                    variant="primary"
                    aria-label={t('projectPreset.applyNamed', preset.name)}
                    onClick={() => onApply(preset)}
                  >
                    {t('projectPreset.apply')}
                  </Button>
                  <DeleteButton
                    label={t('projectPreset.delete', preset.name)}
                    description={t('projectPreset.deleteDescription')}
                    disabled={action.busy}
                    onDelete={() => api.deleteProjectPreset(projectId, preset.id)}
                    onDeleted={() => {
                      onDelete(preset);
                      void queries.invalidateQueries({ queryKey });
                      nameInput.current?.focus({ preventScroll: true });
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          query.isSuccess && <EmptyState label={t('projectPreset.empty')} />
        )}
      </PaginatedListFeedback>
    </div>
  );
}
