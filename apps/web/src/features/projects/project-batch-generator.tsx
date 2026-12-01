import { useId, useRef, useState } from 'react';
import { DownloadIcon, UploadIcon } from '@radix-ui/react-icons';
import { useQueryClient } from '@tanstack/react-query';
import type { Asset, ProjectBatchDraft } from '@comfyshop/api-client';
import { Button, Dialog, Field, FileInput, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { PickerDialogContent } from '../../components/picker-dialog';
import { useAction } from '../../components/use-action';
import { downloadFile } from '../../data/download';
import { createRequestId } from '../../data/request-id';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import type { ParameterRow } from '../workflows/parameter-layout';
import { batchCsvTemplate, batchLabelColumn, readBatchCsv } from './project-batch-csv';
import { ProjectBatchProgress, projectBatchKey } from './project-batches';

const maxRows = 100;
const maxCsvBytes = 5 * 1024 * 1024;
const maxLabel = 200;
type DraftRow = ProjectBatchDraft['rows'][number];
type BatchRow = { id: string; draft: DraftRow; error?: string };

function importRows(table: string[][] | null, fields: ParameterRow[]): BatchRow[] {
  if (!table?.length) throw new Error(t('projectBatch.csvInvalid'));
  const [header, ...body] = table;
  const fieldsById = new Map(fields.map((field) => [field.id, field.id]));
  const columns = header.map((cell) => {
    const key = cell.trim();
    return key === batchLabelColumn ? key : fieldsById.get(key);
  });
  if (columns.some((id) => !id) || new Set(columns).size !== columns.length)
    throw new Error(t('projectBatch.csvColumns'));
  if (!body.length) throw new Error(t('projectBatch.csvEmpty'));
  if (body.length > maxRows) throw new Error(t('projectBatch.limit', maxRows));
  return body.map((cells, index) => {
    const name = cells[columns.indexOf(batchLabelColumn)]?.trim();
    const label = name || t('projectBatch.csvRow', index + 2);
    const inputValues: DraftRow['inputValues'] = {};
    for (const [index, id] of columns.entries()) {
      const cell = cells[index];
      if (id && id !== batchLabelColumn && cell?.trim()) inputValues[id] = cell;
    }
    return {
      id: String(index),
      draft: { label, inputValues },
      error:
        cells.length !== columns.length
          ? t('projectBatch.columnCount')
          : Array.from(label).length > maxLabel
            ? t('projectBatch.labelTooLong', maxLabel)
            : undefined,
    };
  });
}

export function ProjectBatchGenerator({
  projectId,
  base,
  fields,
  disabled,
}: {
  projectId: string;
  base: Omit<ProjectBatchDraft, 'rows'>;
  fields: ParameterRow[];
  disabled: boolean;
}) {
  const { api, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const imageFieldId = useId();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [selectedField, setSelectedField] = useState('');
  const [validation, setValidation] = useState<{
    fingerprint: string;
    errors: (string | null)[];
  }>();
  const [batchId, setBatchId] = useState<string>();
  const [csvName, setCsvName] = useState('');
  const attempt = useRef<{ fingerprint: string; id: string }>(null);
  const action = useAction(t('app.theActionFailed'));
  const imageFields = fields.filter((field) => field.kind === 'image');
  const imageField = imageFields.find(({ id }) => id === selectedField) ?? imageFields[0];
  const draft = { ...base, rows: rows.map(({ draft }) => draft) };
  const fingerprint = JSON.stringify(draft);
  const rowErrors = validation?.fingerprint === fingerprint ? validation.errors : undefined;
  const invalidRows = rows.filter((row, index) => row.error || rowErrors?.[index]).length;
  const ready = !!rowErrors && rowErrors.every((error) => error === null);
  const canValidate = !!rows.length && rows.every((row) => !row.error);
  const title = t(batchId ? 'projectBatch.progress' : 'projectBatch.generate');

  function changeOpen(next: boolean) {
    if (action.busy) return;
    setOpen(next);
    if (next || !batchId) return;
    setBatchId(undefined);
    setRows([]);
    setCsvName('');
    setValidation(undefined);
    attempt.current = null;
  }

  function appendAssets(assets: Asset[], fieldId: string) {
    action.clearError();
    setValidation(undefined);
    setRows((prior) => {
      const next = new Map(prior.map((row) => [row.id, row]));
      for (const asset of assets) {
        const id = `${fieldId}:${asset.id}`;
        if (next.size === maxRows || next.has(id)) continue;
        next.set(id, {
          id,
          draft: {
            label: Array.from(asset.filename.trim()).slice(0, maxLabel).join('') || asset.id,
            inputValues: { [fieldId]: { assetId: asset.id } },
          },
        });
      }
      return [...next.values()];
    });
  }

  async function loadCsv(file: File) {
    if (file.size > maxCsvBytes) throw new Error(t('projectBatch.csvSize'));
    const bytes = await file.arrayBuffer();
    let csv: string;
    try {
      csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error(t('projectBatch.csvInvalid'));
    }
    // 多读取一条数据行用于判定超限，避免为大表分配整张清单。
    setRows(importRows(readBatchCsv(csv, maxRows + 2), fields));
    setValidation(undefined);
    setCsvName(file.name);
  }

  async function validate() {
    setValidation(undefined);
    const { errors } = await api.validateProjectBatch(projectId, draft);
    setValidation({ fingerprint, errors });
  }

  async function submit() {
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, id: createRequestId() };
    const batch = await api.createProjectBatch(projectId, { ...draft, id: attempt.current.id });
    const key = projectBatchKey(state.userId, workspaceScope, projectId);
    queries.setQueryData([...key, batch.id], batch);
    setBatchId(batch.id);
    await Promise.all(
      [key, ['tasks'], ['task-activity'], ['executions']].map((queryKey) =>
        queries.invalidateQueries({ queryKey }),
      ),
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <Dialog.Trigger asChild>
        <Button variant="secondary" size="large" disabled={disabled}>
          {t('projectBatch.generate')}
        </Button>
      </Dialog.Trigger>
      <PickerDialogContent
        title={title}
        className="project-batch-dialog"
        description={batchId ? undefined : t('projectBatch.commonInputs')}
        footer={
          !batchId && (
            <div className="project-batch-tools project-batch-submit">
              {action.error && (
                <p className="form-error" role="alert">
                  {action.error}
                </p>
              )}
              {action.busy && (
                <span className="form-hint" role="status">
                  {t('accountDialog.processing')}
                </span>
              )}
              {!action.busy && invalidRows > 0 && (
                <span className="form-hint" role="status">
                  {t('projectBatch.invalidRows', invalidRows)}
                </span>
              )}
              <Button
                disabled={!canValidate || action.busy}
                onClick={() => void action.run(validate)}
              >
                {t('projectBatch.validate')}
              </Button>
              <Button
                variant="primary"
                disabled={!ready || action.busy}
                onClick={() => void action.run(submit)}
              >
                {t('projectBatch.submit', rows.length)}
              </Button>
            </div>
          )
        }
      >
        {() =>
          batchId ? (
            <ProjectBatchProgress
              projectId={projectId}
              batchId={batchId}
              onFollow={() => changeOpen(false)}
            />
          ) : (
            <div className="project-batch-content">
              <div className="project-batch-tools">
                {imageField && imageFields.length > 1 && (
                  <Field htmlFor={imageFieldId} label={t('projectBatch.imageField')}>
                    <Select
                      id={imageFieldId}
                      label={t('projectBatch.imageField')}
                      value={imageField.id}
                      disabled={action.busy}
                      onValueChange={setSelectedField}
                      options={imageFields.map((field) => ({
                        value: field.id,
                        label: `${field.displayName || field.label} · ${field.id}`,
                      }))}
                    />
                  </Field>
                )}
                {imageField && (
                  <AssetLibraryPicker
                    multiple
                    limit={maxRows - rows.length}
                    size="normal"
                    label={t('projectBatch.pickImages')}
                    kind="image"
                    contentTypes={imageField.acceptedContentTypes}
                    disabled={action.busy || rows.length === maxRows}
                    onSelect={(assets) => appendAssets(assets, imageField.id)}
                  />
                )}
                <FileInput
                  variant="inline"
                  accept=".csv,text/csv"
                  aria-label={t('projectBatch.import')}
                  disabled={action.busy}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void action.run(() => loadCsv(file));
                  }}
                >
                  <UploadIcon />
                  {t('projectBatch.import')}
                </FileInput>
                <Button
                  disabled={action.busy}
                  onClick={() =>
                    downloadFile(
                      new Blob([batchCsvTemplate(fields.map(({ id }) => id))], {
                        type: 'text/csv;charset=utf-8',
                      }),
                      'batch-parameters.csv',
                    )
                  }
                >
                  <DownloadIcon />
                  {t('projectBatch.template')}
                </Button>
              </div>
              <p className="form-hint">{t('projectBatch.csvHelp', maxRows)}</p>
              {csvName && (
                <span className="project-batch-name form-hint" role="status">
                  {csvName}
                </span>
              )}
              {rows.length > 0 && (
                <ol className="project-batch-list" aria-label={t('projectBatch.generate')}>
                  {rows.map(({ id, draft: { label }, error }, index) => {
                    const issue = error || rowErrors?.[index];
                    return (
                      <li className="project-batch-row" key={id}>
                        <div className="project-batch-name">
                          <strong>{label}</strong>
                          {issue && (
                            <p className="form-error" role="alert">
                              {issue}
                            </p>
                          )}
                        </div>
                        {!issue && (
                          <span className="form-hint" role="status">
                            {t(rowErrors ? 'projectBatch.valid' : 'projectBatch.unchecked')}
                          </span>
                        )}
                        <Button
                          size="small"
                          variant="ghost"
                          aria-label={t('inputField.remove', label)}
                          disabled={action.busy}
                          onClick={() => {
                            setRows((prior) => prior.filter((row) => row.id !== id));
                            action.clearError();
                            setValidation(undefined);
                          }}
                        >
                          {t('projectBatch.remove')}
                        </Button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )
        }
      </PickerDialogContent>
    </Dialog.Root>
  );
}
