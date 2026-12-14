import { useEffect, useRef, useState } from 'react';
import type { TvNode } from '@comfyshop/api-client';
import { Button, Dialog, DialogContent, DialogClose, IconButton } from '@comfyshop/ui';
import { ArchiveIcon, DownloadIcon, LayersIcon, PlayIcon } from '@radix-ui/react-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useMachines, useWorkspace } from '../../app/use-workspace';
import { isTaskActive } from '../../domain/types';
import { runMachineKey, runMachineSelection } from '../workflows/use-run-machines';
import { workflowFormKey, workflowFormQuery } from '../workflows/workflow-form-query';
import { useTvSubmit, machineProblem } from './use-tv-submit';
import { t } from '../../app/i18n';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { createRequestId } from '../../data/request-id';
import { useAssetLibraryActions } from '../assets/asset-queries';
import { useTvEditor, type TvCanvasData } from './tv-context';
import { materialFor, materialLabel } from './tv-graph';

function selectedMaterials(nodes: TvNode[], data: TvCanvasData) {
  const seen = new Set<string>();
  return nodes.flatMap((node) => {
    const material = materialFor(node, data);
    if (!material) return [];
    const key =
      'text' in material
        ? 'text:' + node.id
        : (material.output ? 'output:' : 'asset:') + material.item.id;
    if (seen.has(key)) return [];
    seen.add(key);
    const filename =
      'text' in material
        ? materialLabel(node, material).replace(/\.txt$/i, '') + '.txt'
        : material.item.filename;
    return [{ key, filename, material }];
  });
}

export function TvBatchActions({ nodes }: { nodes: TvNode[] }) {
  const editor = useTvEditor();
  const library = useAssetLibraryActions();
  const { titleRef, focusProps } = useDialogFocus();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState(() => new Set<string>());
  const uploads = useRef(new Map<string, string>());
  useEffect(() => () => controller.current?.abort(), []);
  const entries = selectedMaterials(nodes, editor.data);
  const { api, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const submit = useTvSubmit();
  const [submitted, setSubmitted] = useState(() => new Set<string>());
  const configured = nodes.filter((node) => node.workflow);
  const candidates = configured.filter(
    (node) => !submitted.has(node.id) && !isTaskActive(editor.data.tasks[node.id]?.status),
  );
  const needsMachine = candidates.some(
    ({ workflow }) =>
      workflow && editor.data.workflows[workflow.versionId]?.worker.connection !== 'platform',
  );
  const machines = useMachines(open && needsMachine);
  if (!entries.length && !configured.length) return null;
  const pending = entries.filter(
    ({ key, material }) =>
      !saved.has(key) &&
      !('item' in material && 'savedAt' in material.item && material.item.savedAt),
  );
  async function save({ material, key, filename }: (typeof pending)[number]) {
    if ('text' in material) {
      const id = uploads.current.get(key) ?? createRequestId();
      uploads.current.set(key, id);
      const file = new File([material.text], filename, { type: 'text/plain' });
      const [asset] = await library.saveEdited([{ file, id }]);
      if (!asset) return;
    } else if (material.output) await library.saveArtifact(material.item.id);
    else {
      const asset = await library.save(material.item.id);
      if (!asset) return;
      editor.rememberAsset(asset);
    }
    setSaved((prior) => new Set(prior).add(key));
  }

  async function generate(node: TvNode, signal: AbortSignal) {
    const settings = node.workflow;
    const workflow = settings && editor.data.workflows[settings.versionId];
    if (!settings || !workflow) throw new Error(t('tv.chooseWorkflow'));
    const { worker } = workflow;
    const recent = queries.getQueryData<string | null>(
      runMachineKey(state.userId, worker, workspaceScope),
    );
    const selection = runMachineSelection(worker, machines.data, settings.machineId ?? recent);
    const problem = machineProblem(selection);
    if (problem) throw new Error(problem);
    const key = workflowFormKey(state.userId, workflow.id, workflow.versionId, workspaceScope);
    const form = await queries.fetchQuery(
      workflowFormQuery(api, key, selection.machine, selection),
    );
    await submit(node, workflow, settings, form, selection.machine?.id ?? '', signal);
    setSubmitted((prior) => new Set(prior).add(node.id));
  }

  async function run(action: 'download' | 'save' | 'generate') {
    if (controller.current || !editor.editable) return;
    const abort = new AbortController();
    controller.current = abort;
    const { signal } = abort;
    setBusy(true);
    setErrors([]);
    const jobs =
      action === 'generate'
        ? candidates.map((node) => ({
            name: materialLabel(node, materialFor(node, editor.data)),
            execute: () => generate(node, signal),
          }))
        : pending.map((entry) => ({ name: entry.filename, execute: () => save(entry) }));
    const progress = (done: number) =>
      setStatus(t('tv.batchProgress', done, action === 'download' ? entries.length : jobs.length));
    progress(0);
    try {
      if (action === 'download') {
        const { downloadMaterials } = await import('./tv-batch-download');
        await downloadMaterials(entries, signal, progress);
        setStatus(t('tv.zipReady', entries.length));
        return;
      }
      const failed: string[] = [];
      let completed = 0;
      for (const [index, job] of jobs.entries()) {
        if (signal.aborted) break;
        try {
          await job.execute();
          completed++;
        } catch (error) {
          if (signal.aborted) break;
          failed.push(
            job.name +
              ' · ' +
              (error instanceof Error
                ? error.message
                : t(action === 'save' ? 'mediaEdit.saveFailed' : 'runForm.couldNotSubmit')),
          );
        }
        progress(index + 1);
      }
      setErrors(failed);
      setStatus(t(action === 'generate' ? 'tv.batchSubmitted' : 'tv.batchSaved', completed));
    } catch (error) {
      setStatus('');
      if (!signal.aborted)
        setErrors([error instanceof Error ? error.message : t('workflowDialog.downloadFailed')]);
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  const title = t('tv.batchActions');
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setStatus('');
          setErrors([]);
          setSaved(new Set());
          setSubmitted(new Set());
          uploads.current.clear();
        }
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <IconButton label={title}>
          <LayersIcon />
        </IconButton>
      </Dialog.Trigger>
      <DialogContent size="compact" className="tv-batch-actions" {...focusProps}>
        <header className="compact-dialog-heading">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {title}
          </Dialog.Title>
          <DialogClose label={t('common.close')} disabled={busy} />
        </header>
        <Dialog.Description asChild>
          <div className="form-hint">
            {entries.length > 0 && <div>{t('tv.batchMaterials', entries.length)}</div>}
            {configured.length > 0 && <div>{t('tv.batchRunHelp')}</div>}
          </div>
        </Dialog.Description>
        {entries.length > 0 && (
          <div className="tv-action-row">
            <Button disabled={busy || !pending.length} onClick={() => void run('save')}>
              <ArchiveIcon />
              {t('tv.batchSave')} ({pending.length})
            </Button>
            <Button disabled={busy} onClick={() => void run('download')}>
              <DownloadIcon />
              {t('tv.batchDownload')}
            </Button>
          </div>
        )}
        {configured.length > 0 && (
          <Button
            variant="primary"
            disabled={busy || !candidates.length || (needsMachine && machines.isLoading)}
            onClick={() => void run('generate')}
          >
            <PlayIcon />
            {t('tv.batchGenerate')} ({candidates.length})
          </Button>
        )}
        {status && <div role="status">{status}</div>}
        {errors.length > 0 && (
          <div className="form-error" role="alert">
            {errors.join('\n')}
          </div>
        )}
        {busy && <Button onClick={() => controller.current?.abort()}>{t('tv.stopBatch')}</Button>}
      </DialogContent>
    </Dialog.Root>
  );
}
