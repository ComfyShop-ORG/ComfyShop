import { useEffect, useId, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogClose,
  Field,
  IconButton,
  ProgressBar,
  Select,
  Switch,
} from '@comfyshop/ui';
import { DownloadIcon, Share2Icon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { downloadFile } from '../../data/download';
import { editedFile, type EditedFile } from '../media-editor/media-edit';
import { frameSize, type SequenceSegment } from './tv-sequence';

export function TvSequenceExportDialog({
  name,
  segments,
  disabled,
  mobile,
  pause,
  onSave,
}: {
  name: string;
  segments: SequenceSegment[];
  disabled: boolean;
  mobile: boolean;
  pause: () => void;
  onSave: (file: EditedFile) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [ratio, setRatio] = useState('source');
  const [resolution, setResolution] = useState('720');
  const [fps, setFps] = useState('30');
  const [sound, setSound] = useState(true);
  const [percent, setPercent] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const rendered = useRef<{ key: string; file: EditedFile } | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const { titleRef, focusProps } = useDialogFocus();
  const id = useId();
  const busy = percent !== undefined;
  const hasSound = segments.some(({ media }) => media.video && media.hasAudio !== false);
  const dimensions = frameSize(ratio, Number(resolution), segments[0]);
  const title = t('tv.sequence.export');
  const duration = segments.at(-1)?.end ?? 0;

  async function render(save: boolean) {
    if (abort.current || disabled) return;
    pause();
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    const options = { ...dimensions, frameRate: Number(fps), withAudio: sound && hasSound };
    const key = JSON.stringify([
      options,
      segments.map((clip) => [clip.media.video || clip.media.src, clip.inMs, clip.sourceEndMs]),
    ]);
    setError('');
    setPercent(0);
    try {
      if (rendered.current?.key !== key) {
        rendered.current = null;
        const { exportSequence } = await import('./tv-sequence-export');
        const blob = await exportSequence(segments, options, signal, setPercent);
        signal.throwIfAborted();
        rendered.current = { key, file: editedFile(blob, name, 'timeline.mp4') };
      }
      const { file } = rendered.current;
      if (save) {
        setSaving(true);
        await onSave(file);
        setOpen(false);
      } else downloadFile(file.file, file.file.name);
    } catch (cause) {
      if (!signal.aborted)
        setError(
          cause instanceof Error && cause.message ? cause.message : t('tv.sequence.exportFailed'),
        );
    } finally {
      setPercent(undefined);
      setSaving(false);
      abort.current = null;
    }
  }
  const fields = [
    {
      label: t('tv.sequence.ratio'),
      value: ratio,
      set: setRatio,
      options: ['source', '16:9', '9:16', '1:1'].map((value) => ({
        value,
        label: value === 'source' ? t('tv.sequence.firstRatio') : value,
      })),
    },
    {
      label: t('tv.sequence.resolution'),
      value: resolution,
      set: setResolution,
      options: ['480', '720', '1080'].map((value) => ({ value, label: value + 'p' })),
    },
    {
      label: t('tv.sequence.fps'),
      value: fps,
      set: setFps,
      options: ['24', '25', '30', '60'].map((value) => ({ value, label: value + ' fps' })),
    },
  ];
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) pause();
        setError('');
        rendered.current = null;
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        {mobile ? (
          <IconButton label={title} disabled={disabled}>
            <Share2Icon />
          </IconButton>
        ) : (
          <Button size="small" disabled={disabled}>
            <Share2Icon />
            {title}
          </Button>
        )}
      </Dialog.Trigger>
      <DialogContent
        size="form"
        className="tv-sequence-export"
        {...focusProps}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <header className="compact-dialog-heading">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {title}
          </Dialog.Title>
          <DialogClose label={t('common.close')} disabled={busy} />
        </header>
        <Dialog.Description className="form-hint">
          {t('tv.sequence.summary', segments.length, duration.toFixed(2))} · {dimensions.width} ×{' '}
          {dimensions.height} · MP4
        </Dialog.Description>
        <div className="tv-sequence-export-options">
          {fields.map(({ label, value, set, options }, index) => (
            <Field key={label} label={label} htmlFor={id + index}>
              <Select
                id={id + index}
                label={label}
                value={value}
                onValueChange={set}
                options={options}
                disabled={busy}
              />
            </Field>
          ))}
        </div>
        {hasSound && (
          <label className="tv-action-row">
            <Switch checked={sound} onCheckedChange={setSound} disabled={busy} />
            {t('tv.sequence.sound')}
          </label>
        )}
        <div className="form-hint">{t('tv.sequence.saveHint')}</div>
        {error && (
          <div role="alert" className="form-error">
            {error}
          </div>
        )}
        {busy && <ProgressBar label={title} value={saving ? null : percent} />}
        <footer className="tv-action-row">
          {busy ? (
            <Button disabled={saving} onClick={() => abort.current?.abort()}>
              {saving ? t('tv.saving') : t('deleteButton.cancel') + ' · ' + percent + '%'}
            </Button>
          ) : (
            <>
              <Button disabled={disabled} onClick={() => void render(false)}>
                <DownloadIcon />
                {t('tv.sequence.download')}
              </Button>
              <Button disabled={disabled} variant="primary" onClick={() => void render(true)}>
                {t('imageEdit.saveToCanvas')}
              </Button>
            </>
          )}
        </footer>
      </DialogContent>
    </Dialog.Root>
  );
}
