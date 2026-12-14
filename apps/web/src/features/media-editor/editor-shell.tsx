import { useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { t } from '../../app/i18n';
import { EditorWindowActions } from './editor-loading';
import { EditSaveButton } from './edit-save-button';
import type { EditorCommands, EditorSession, EditedFile, EditSaveMode } from './media-edit';

export type PrepareEdit = (
  mode: EditSaveMode,
  signal: AbortSignal,
  progress: (value: number) => void,
) => EditedFile[] | Promise<EditedFile[]>;

export function EditorShell({
  loading,
  tools,
  count = 1,
  ready,
  error,
  replaceLabel,
  prepare,
  onKeyDown,
  children,
  canvasTarget,
  onSave,
  close,
  view,
}: EditorSession & {
  loading: boolean;
  tools: ReactNode;
  count?: number;
  ready: boolean;
  error?: string;
  replaceLabel?: string;
  prepare: PrepareEdit;
  onKeyDown?: EditorCommands['onKeyDown'];
  children: ReactNode;
}) {
  const saveToCanvas = !!canvasTarget;
  const [phase, setPhase] = useState<'prepare' | 'save'>();
  const [progress, setProgress] = useState<number>();
  const [failure, setFailure] = useState('');
  const active = useRef<AbortController | null>(null);
  const cached = useRef<{ prepare: PrepareEdit; mode: EditSaveMode; files: EditedFile[] } | null>(
    null,
  );
  useImperativeHandle(view.commands, () => ({
    busy: !!phase,
    canCancel: phase === 'prepare',
    onKeyDown: !phase && !loading ? onKeyDown : undefined,
  }));
  useEffect(() => () => active.current?.abort(), []);
  async function save(mode: EditSaveMode) {
    if (active.current || !ready) return;
    const job = new AbortController();
    active.current = job;
    setPhase('prepare');
    setProgress(undefined);
    setFailure('');
    try {
      if (cached.current?.prepare !== prepare || cached.current.mode !== mode) {
        const files = await prepare(mode, job.signal, (value) => {
          if (!job.signal.aborted) setProgress(Math.round(value * 100));
        });
        job.signal.throwIfAborted();
        cached.current = { prepare, mode, files };
      }
      setPhase('save');
      await onSave(cached.current.files, mode);
      if (!job.signal.aborted) close();
    } catch (cause) {
      if (!job.signal.aborted)
        setFailure(cause instanceof Error ? cause.message : t('mediaEdit.saveFailed'));
    } finally {
      active.current = null;
      if (!job.signal.aborted) setPhase(undefined);
    }
  }
  const label =
    phase === 'save'
      ? t('mediaEdit.saving')
      : phase === 'prepare'
        ? t('mediaEdit.exporting') + (progress !== undefined ? ` ${progress}%` : '')
        : saveToCanvas
          ? t('imageEdit.saveToCanvas')
          : count > 1
            ? t('mediaEdit.saveParts', count)
            : t('imageEdit.save');
  return (
    <>
      <div className="media-edit-shell" hidden={loading} inert={loading || undefined}>
        <header className="ui-action-row media-edit-heading">
          <div className="ui-action-row media-edit-tools" inert={!!phase || undefined}>
            {tools}
          </div>
          <div className="media-edit-actions">
            <EditSaveButton
              canvas={saveToCanvas}
              label={label}
              short={
                phase
                  ? label
                  : t(saveToCanvas ? 'imageEdit.saveCanvasShort' : 'imageEdit.saveShort')
              }
              disabled={!ready || !!phase}
              count={count}
              replaceLabel={replaceLabel}
              save={(mode) => void save(mode)}
            />
            <EditorWindowActions
              fullscreen={view.fullscreen}
              setFullscreen={view.setFullscreen}
              disabled={phase === 'save'}
              close={() => {
                active.current?.abort();
                close();
              }}
            />
          </div>
        </header>
        <div className="media-edit-body" inert={!!phase || undefined}>
          {children}
        </div>
        {(error || failure) && (
          <p role="alert" className="form-error">
            {error || failure}
          </p>
        )}
      </div>
      {loading && view.loading(error)}
    </>
  );
}
