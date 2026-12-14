import { useDeferredValue, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { ChevronDownIcon } from '@radix-ui/react-icons';
import { Button, SearchField, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { PageToolbar } from '../../components/page-toolbar';
import { PickerDialog } from '../../components/picker-dialog';
import type { Workflow, WorkflowFilters } from '../../domain/types';
import { WorkflowCollection } from './workflow-collection';

export type OpenWorkflow = (workflow: Workflow, source: HTMLElement) => void;

const sources = [
  { value: 'public', label: t('workflowCollection.publicWorkflows') },
  { value: 'mine', label: t('projects.workspaceWorkflows') },
] as const;

export function WorkflowChoices({
  scrollRoot,
  onSelect,
  initialScope = 'public',
  inpaintArtifactId,
  outputKind,
}: {
  scrollRoot: HTMLDivElement;
  initialScope?: (typeof sources)[number]['value'];
  inpaintArtifactId?: string;
  outputKind?: WorkflowFilters['outputKind'];
  onSelect: (workflow: Workflow) => void;
}) {
  const [text, setText] = useState('');
  const [scope, setScope] = useState(initialScope);
  const search = useDeferredValue(text.trim());
  const source = sources.find(({ value }) => value === scope)?.label;
  const emptyLabel =
    !search && outputKind
      ? outputKind === 'any'
        ? t('workflowCollection.noCanvasWorkflows', source)
        : t('workflowCollection.noWorkflowsForOutput', source, t(`tv.kind.${outputKind}`))
      : undefined;
  return (
    <>
      <PageToolbar className="project-workflow-tools" standalone>
        <Select
          label={t('projects.workflowSource')}
          options={sources}
          value={scope}
          onValueChange={(value) => setScope(value === 'mine' ? 'mine' : 'public')}
        />
        <SearchField
          aria-label={t('app.searchWorkflows')}
          placeholder={t('app.searchWorkflows')}
          clearLabel={t('app.clearSearch')}
          maxLength={120}
          value={text}
          onValueChange={setText}
        />
      </PageToolbar>
      <WorkflowCollection
        scope={scope}
        search={search}
        scrollRoot={scrollRoot}
        inpaintArtifactId={inpaintArtifactId}
        outputKind={outputKind}
        emptyLabel={emptyLabel}
        onReset={() => setText('')}
        onSelect={onSelect}
      />
    </>
  );
}

export function WorkflowPicker({
  label,
  description,
  selection,
  primary,
  disabled,
  outputKind,
  size,
  trigger,
  onSelect,
}: {
  label: string;
  description?: string;
  selection?: string;
  primary?: boolean;
  disabled?: boolean;
  outputKind?: WorkflowFilters['outputKind'];
  size?: ComponentProps<typeof Button>['size'];
  trigger?: Pick<ComponentProps<typeof Button>, 'children' | 'className' | 'variant'>;
  onSelect: OpenWorkflow;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const picked = useRef<Workflow | undefined>(undefined);
  const selectionLabel = selection ? `${label} · ${selection}` : undefined;
  return (
    <PickerDialog
      title={label}
      description={description}
      trigger={
        <Button
          ref={triggerRef}
          className={trigger?.className}
          size={size}
          variant={trigger?.variant ?? (primary ? 'primary' : selection ? 'ghost' : 'secondary')}
          disabled={disabled}
          aria-label={selectionLabel ?? (trigger ? label : undefined)}
          title={selectionLabel}
        >
          {trigger?.children ??
            (selection ? (
              <>
                <span>{selection}</span>
                <ChevronDownIcon aria-hidden="true" />
              </>
            ) : (
              label
            ))}
        </Button>
      }
      onCloseAutoFocus={(event) => {
        if (!picked.current || !triggerRef.current) return;
        event.preventDefault();
        const workflow = picked.current;
        picked.current = undefined;
        triggerRef.current.focus({ preventScroll: true });
        onSelect(workflow, triggerRef.current);
      }}
    >
      {(scrollRoot, close) => (
        <WorkflowChoices
          scrollRoot={scrollRoot}
          outputKind={outputKind}
          onSelect={(workflow) => {
            picked.current = workflow;
            close();
          }}
        />
      )}
    </PickerDialog>
  );
}
