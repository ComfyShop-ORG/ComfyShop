import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TvResultLayout, TvResultSettings, Workflow } from '@comfyshop/api-client';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DismissibleDialog,
  Field,
  Input,
  Select,
} from '@comfyshop/ui';
import { restoreFocusOnClose } from '../../components/use-dialog-focus';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { DialogActions } from '../../components/dialog-actions';
import { useAction } from '../../components/use-action';

const modes = [
  { value: 'default', label: t('workflowTvResults.default') },
  { value: 'sequence', label: t('workflowTvResults.sequence') },
  { value: 'grid', label: t('workflowTvResults.grid') },
] as const;

export function WorkflowTvResults({
  workflow,
  onClose,
  notify,
  restoreFocus,
}: {
  workflow: Workflow;
  notify: (message: string) => void;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { api } = useWorkspace();
  const action = useAction(t('parameterEditor.couldNotSave'));
  const settings = useQuery({
    queryKey: ['workflow-tv-results', workflow.id, workflow.versionId],
    queryFn: ({ signal }) => api.workflowTvResults(workflow.id, workflow.versionId, signal),
    staleTime: 0,
  });
  return (
    <DismissibleDialog onClose={onClose} busy={action.busy}>
      <DialogContent size="form" onCloseAutoFocus={restoreFocusOnClose(restoreFocus)}>
        <div className="compact-dialog-heading">
          <Dialog.Title>{t('workflowTvResults.title')}</Dialog.Title>
          <DialogClose label={t('common.close')} disabled={action.busy} />
        </div>
        <Dialog.Description className="form-hint">
          {t('workflowTvResults.description', workflow.version)}
        </Dialog.Description>
        {settings.data ? (
          <ResultLayoutForm
            settings={settings.data}
            busy={action.busy}
            error={action.error}
            onSave={(layout) =>
              void action.run(async () => {
                await api.saveWorkflowTvResults(workflow.id, workflow.versionId, layout);
                await settings.refetch();
                notify(t('workflowSettings.saved'));
                onClose();
              })
            }
          />
        ) : settings.error ? (
          <p role="alert" className="form-error">
            {settings.error.message}
          </p>
        ) : (
          <p role="status" className="form-hint">
            {t('common.loading')}
          </p>
        )}
      </DialogContent>
    </DismissibleDialog>
  );
}

function ResultLayoutForm({
  settings,
  busy,
  error,
  onSave,
}: {
  settings: TvResultSettings;
  busy: boolean;
  error: string;
  onSave: (layout: TvResultLayout | null) => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<TvResultLayout['mode'] | 'default'>(
    settings.layout?.mode ?? 'default',
  );
  const [outputNode, setOutputNode] = useState(settings.layout?.outputNodeId ?? '');
  const [outputSlot, setOutputSlot] = useState(settings.layout?.outputSlot ?? '');
  const [rows, setRows] = useState(settings.layout?.rowsFieldId ?? '');
  const [columns, setColumns] = useState(settings.layout?.columnsFieldId ?? '');
  const slots = settings.outputNodes.find(({ id }) => id === outputNode)?.slots ?? [];
  const fields = settings.dimensionFields.map(({ id, label }) => ({ value: id, label }));
  const invalid = mode === 'grid' && (!rows || !columns);

  return (
    <form
      className="publish-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || invalid) return;
        onSave(
          mode === 'default'
            ? null
            : {
                mode,
                outputNodeId: outputNode || null,
                outputSlot: outputNode ? outputSlot.trim() || null : null,
                rowsFieldId: mode === 'grid' ? rows : null,
                columnsFieldId: mode === 'grid' ? columns : null,
              },
        );
      }}
    >
      <Field label={t('workflowTvResults.mode')} htmlFor={id + '-mode'}>
        <Select
          id={id + '-mode'}
          label={t('workflowTvResults.mode')}
          value={mode}
          options={modes}
          disabled={busy}
          onValueChange={(value) => setMode(value as typeof mode)}
        />
      </Field>
      {mode !== 'default' && (
        <Field label={t('workflowTvResults.outputNode')} htmlFor={id + '-node'}>
          <Select
            id={id + '-node'}
            label={t('workflowTvResults.outputNode')}
            value={outputNode ? 'node:' + outputNode : 'all'}
            disabled={busy}
            options={[
              { value: 'all', label: t('workflowTvResults.allOutputs') },
              ...settings.outputNodes.map(({ id, label }) => ({
                value: 'node:' + id,
                label: `${label} · ${id}`,
              })),
            ]}
            onValueChange={(value) => {
              setOutputNode(value === 'all' ? '' : value.slice(5));
              setOutputSlot('');
            }}
          />
        </Field>
      )}
      {mode !== 'default' && outputNode && (
        <Field label={t('workflowTvResults.outputSlot')} htmlFor={id + '-slot'}>
          <Input
            id={id + '-slot'}
            value={outputSlot}
            maxLength={256}
            disabled={busy}
            placeholder={t('workflowTvResults.allSlots')}
            list={id + '-slots'}
            onChange={(event) => setOutputSlot(event.target.value)}
          />
          <datalist id={id + '-slots'}>
            {slots.map((slot) => (
              <option value={slot} key={slot} />
            ))}
          </datalist>
        </Field>
      )}
      {mode === 'grid' &&
        [
          { key: 'rows', title: t('workflowTvResults.rows'), value: rows, setValue: setRows },
          {
            key: 'columns',
            title: t('workflowTvResults.columns'),
            value: columns,
            setValue: setColumns,
          },
        ].map(({ key, title, value, setValue }) => (
          <Field key={key} label={title} htmlFor={id + '-' + key}>
            <Select
              id={id + '-' + key}
              label={title}
              value={value}
              placeholder={t('workflowTvResults.chooseField')}
              options={fields}
              disabled={busy}
              onValueChange={setValue}
            />
          </Field>
        ))}
      <DialogActions busy={busy} error={error}>
        <Button type="submit" variant="primary" disabled={busy || invalid}>
          {t('machinesPage.save')}
        </Button>
      </DialogActions>
    </form>
  );
}
