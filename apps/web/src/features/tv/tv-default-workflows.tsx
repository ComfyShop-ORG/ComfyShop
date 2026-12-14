import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Cross2Icon, GearIcon } from '@radix-ui/react-icons';
import { Button, Dialog, DialogClose, DialogContent, FieldHelp, IconButton } from '@comfyshop/ui';
import type { Workflow } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { useAction } from '../../components/use-action';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { WorkflowPicker } from '../catalog/workflow-picker';
import { isMaterialKind, kindIcons, kindLabel, kinds } from './tv-graph';
import type { MaterialKind } from './tv-graph';
import { tvDefaultWorkflowsKey, useTvDefaultWorkflows } from './tv-queries';
import '../../styles/tv-default-workflows.css';

const materialKinds = kinds.filter(isMaterialKind);

function DefaultWorkflowCard({
  kind,
  workflow,
  busy,
  onChange,
}: {
  kind: MaterialKind;
  workflow: Workflow | null | undefined;
  busy: boolean;
  onChange: (workflow: Workflow | null) => void;
}) {
  const label = kindLabel(kind);
  const Icon = kindIcons[kind];
  const configured = workflow !== undefined;
  const action = t(configured ? 'tv.changeWorkflow' : 'tv.chooseWorkflow');
  const name = workflow?.name ?? (configured ? t('tv.defaultWorkflowUnavailable') : action);
  const selection = workflow ? `${name} · v${workflow.version}` : configured ? name : undefined;

  return (
    <div className="tv-default-workflow-card" role="group" aria-label={label}>
      <WorkflowPicker
        label={action}
        description={t('tv.workflowOutputFilter', label)}
        outputKind={kind}
        selection={selection}
        disabled={busy}
        onSelect={onChange}
        trigger={{
          variant: 'secondary',
          className: 'tv-default-workflow-trigger',
          children: (
            <>
              <span className="tv-default-workflow-kind">
                <Icon aria-hidden="true" />
                {label}
                {workflow && (
                  <span className="tv-default-workflow-version">v{workflow.version}</span>
                )}
              </span>
              <span className="tv-default-workflow-name">{name}</span>
            </>
          ),
        }}
      />
      {configured && (
        <IconButton
          size="normal"
          className="tv-default-workflow-clear"
          label={t('tv.clearDefaultWorkflow', label)}
          disabled={busy}
          onClick={() => onChange(null)}
        >
          <Cross2Icon aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

export function TvDefaultWorkflowsSettings() {
  const [open, setOpen] = useState(false);
  const { api, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const key = tvDefaultWorkflowsKey(state.userId, workspaceScope);
  const query = useTvDefaultWorkflows(open);
  const { busy, error, run, clearError } = useAction();
  const { titleRef, focusProps } = useDialogFocus();
  const defaults = query.data?.defaults;
  const title = t('tv.defaultWorkflows');

  function update(kind: MaterialKind, workflow: Workflow | null) {
    void run(async () => {
      const result = await api.setTvDefaultWorkflow(
        kind,
        workflow && { workflowId: workflow.id, versionId: workflow.versionId },
      );
      await queries.cancelQueries({ queryKey: key, exact: true });
      queries.setQueryData(key, result);
    });
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          clearError();
          setOpen(next);
        }
      }}
    >
      <Dialog.Trigger asChild>
        <IconButton responsiveLabel label={title}>
          <GearIcon aria-hidden="true" />
        </IconButton>
      </Dialog.Trigger>
      <DialogContent
        size="form"
        placement="top"
        className="tv-default-workflows"
        aria-describedby={undefined}
        {...focusProps}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <header className="compact-dialog-heading">
          <div className="ui-field-label">
            <Dialog.Title ref={titleRef} tabIndex={-1}>
              {title}
            </Dialog.Title>
            <FieldHelp label={t('common.fieldHelp', title)} help={t('tv.defaultWorkflowsHint')} />
          </div>
          <DialogClose label={t('common.close')} disabled={busy} />
        </header>
        {defaults ? (
          <div className="tv-default-workflow-cards">
            {materialKinds.map((kind) => (
              <DefaultWorkflowCard
                key={kind}
                kind={kind}
                workflow={defaults[kind]}
                busy={busy}
                onChange={(picked) => update(kind, picked)}
              />
            ))}
          </div>
        ) : query.error ? (
          <div className="inline-status" role="alert">
            {query.error.message}
            <Button size="small" onClick={() => void query.refetch()}>
              {t('app.retry')}
            </Button>
          </div>
        ) : (
          <p className="form-hint" role="status">
            {t('common.loading')}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog.Root>
  );
}
