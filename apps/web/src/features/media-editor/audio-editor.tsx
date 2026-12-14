import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Button, Select } from '@comfyshop/ui';
import {
  DividerVerticalIcon,
  ResetIcon,
  CropIcon,
  PauseIcon,
  PlayIcon,
  ScissorsIcon,
  SpeakerOffIcon,
} from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { AudioWaveform } from '../../components/audio-waveform';
import {
  audioPeaks,
  createAudioEdit,
  audioWav,
  decodeAudio,
  readAudioBytes,
  splitAudio,
  type AudioOperation,
} from './audio-edit';
import { ClipTimeline, timeLabel, useClipControls } from './clip-range';
import { EditorShell, type PrepareEdit } from './editor-shell';
import { editedFile, maxParts, type EditedFile, type EditorSession } from './media-edit';
import { useAudioPlayback } from './use-audio-playback';

const operations = {
  keep: CropIcon,
  remove: ScissorsIcon,
  mute: SpeakerOffIcon,
  split: DividerVerticalIcon,
};

const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((speed) => ({
  label: `${speed}×`,
  value: String(speed),
}));

export default function AudioEditor({
  src,
  filename,
  durationMs,
  mediaStart,
  ...destination
}: EditorSession & { src: string; filename: string; durationMs: number | null }) {
  const [audio, setAudio] = useState<{ buffer: AudioBuffer; peaks: number[] }>();
  const [operation, setOperation] = useState<AudioOperation | 'split'>(
    mediaStart?.kind === 'split' ? 'split' : 'keep',
  );
  const split = operation === 'split';
  const [cuts, setCuts] = useState<number[]>([]);
  const [part, setPart] = useState(0);
  const parts = useMemo(
    () => (audio && split ? splitAudio(audio.buffer, cuts) : []),
    [audio, split, cuts],
  );
  const [speedOpen, setSpeedOpen] = useState(mediaStart?.kind === 'speed');
  const [error, setError] = useState('');
  const [speed, setSpeed] = useState(1);
  const [preservePitch, setPreservePitch] = useState(true);
  const speedId = useId();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(src, { signal: controller.signal });
      const bytes = await readAudioBytes(response);
      const buffer = await decodeAudio(bytes, durationMs, controller.signal);
      if (!controller.signal.aborted) setAudio({ buffer, peaks: audioPeaks(buffer) });
    }
    void load().catch((cause) => {
      if (!controller.signal.aborted)
        setError(
          t(cause instanceof RangeError ? 'mediaEdit.audioTooLarge' : 'mediaEdit.audioUnsupported'),
        );
    });
    return () => controller.abort();
  }, [src, durationMs]);
  const duration = audio?.buffer.duration ?? 0;
  const {
    position,
    playing,
    progress,
    error: playbackError,
    currentTime,
    toggle,
    toggleCurrent,
    seek,
    pause,
    stop,
    resetResult,
  } = useAudioPlayback(audio?.buffer);
  const { start, end, change, markers, onKeyDown } = useClipControls({
    duration,
    seek,
    position,
    currentTime,
    play: toggleCurrent,
    onMark: resetResult,
  });
  function cutAt(time: number) {
    if (!audio || cuts.length >= maxParts - 1) return;
    const sample = Math.round(time * audio.buffer.sampleRate);
    if (sample > 0 && sample < audio.buffer.length && !cuts.includes(sample)) return sample;
  }
  function addCut() {
    const point = cutAt(currentTime());
    if (point === undefined || !audio) return;
    seek(point / audio.buffer.sampleRate);
    setCuts([...cuts, point]);
    setPart(cuts.filter((c) => c < point).length + 1);
  }
  function undoCut() {
    if (!audio || !cuts.length) return;
    const point = cuts[cuts.length - 1];
    seek(point / audio.buffer.sampleRate);
    setCuts(cuts.slice(0, -1));
    setPart(cuts.filter((c) => c < point).length);
  }
  const edit = useMemo(
    () =>
      operation === 'split'
        ? parts[part]?.edit
        : audio && createAudioEdit(audio.buffer, [start, end], operation, speed, preservePitch),
    [audio, start, end, operation, speed, preservePitch, parts, part],
  );
  const ready = !!edit?.duration && !edit.tooLarge;
  const prepare = useCallback<PrepareEdit>(
    async (_, signal, report) => {
      stop();
      if (split) {
        const files: EditedFile[] = [];
        for (const [index, segment] of parts.entries()) {
          const buffer = await segment.edit.render(signal);
          const wav = await audioWav(buffer, signal, (fraction) =>
            report((index + fraction) / parts.length),
          );
          files.push(
            editedFile(wav, filename, `part-${String(index + 1).padStart(3, '0')}.wav`, index),
          );
        }
        return files;
      }
      const renderShare = speed === 1 ? 0 : 0.8;
      const result = await edit!.render(signal, (fraction) => report(fraction * renderShare));
      const wav = await audioWav(result, signal, (fraction) =>
        report(renderShare + fraction * (1 - renderShare)),
      );
      const suffix = speed === 1 ? '' : `-${speed}x-${preservePitch ? 'preserve' : 'shift'}`;
      return [
        editedFile(
          wav,
          filename,
          `${operation}-${Math.round(start * 1000)}-${Math.round(end * 1000)}${suffix}.wav`,
        ),
      ];
    },
    [edit, filename, operation, start, end, speed, preservePitch, stop, split, parts],
  );
  return (
    <EditorShell
      {...destination}
      loading={!audio}
      ready={ready && (!split || cuts.length > 0)}
      count={split ? parts.length : 1}
      onKeyDown={
        split
          ? (event) => {
              if (event.key === ' ') onKeyDown(event);
            }
          : onKeyDown
      }
      error={error || playbackError || (edit?.tooLarge ? t('mediaEdit.audioTooLarge') : '')}
      prepare={prepare}
      replaceLabel={split ? undefined : t('imageEdit.replaceNode')}
      tools={
        <>
          {(Object.keys(operations) as (keyof typeof operations)[]).map((key) => {
            const Icon = operations[key];
            return (
              <Button
                key={key}
                size="small"
                variant={key === operation ? 'secondary' : 'ghost'}
                aria-pressed={key === operation}
                onClick={() => {
                  resetResult();
                  setOperation(key);
                }}
              >
                <Icon />
                {t(`mediaEdit.${key}`)}
              </Button>
            );
          })}
        </>
      }
    >
      {audio && edit && (
        <div className="media-edit-audio">
          <div className="ui-action-row media-edit-transport">
            <div className="ui-action-row">
              <Button size="small" aria-keyshortcuts="Space" onClick={() => void toggle()}>
                {playing === 'original' ? <PauseIcon /> : <PlayIcon />}
                {t(playing === 'original' ? 'mediaPreview.pause' : 'mediaEdit.playOriginal')}
              </Button>
              <output>
                {timeLabel(position)} / {timeLabel(duration)}
              </output>
            </div>
            {split ? (
              <div className="ui-action-row">
                <Button size="small" onClick={addCut} disabled={cutAt(position) === undefined}>
                  <ScissorsIcon />
                  {t('mediaEdit.addCut')}
                </Button>
                <Button size="small" disabled={!cuts.length} onClick={undoCut}>
                  <ResetIcon />
                  {t('frame.undo')}
                </Button>
              </div>
            ) : (
              markers
            )}
          </div>
          <ClipTimeline
            kind="audio"
            range={split ? undefined : [start, end]}
            duration={duration}
            position={position}
            seek={
              split
                ? (time) => {
                    seek(time);
                    setPart(cuts.filter((point) => point <= time * audio.buffer.sampleRate).length);
                  }
                : seek
            }
            pause={pause}
            change={change}
          >
            <AudioWaveform peaks={audio.peaks} progress={position / duration} />
            {split &&
              cuts.map((point) => (
                <span
                  key={point}
                  className="media-edit-cut"
                  style={{ left: `${(100 * point) / audio.buffer.length}%` }}
                />
              ))}
          </ClipTimeline>
          <div className="ui-action-row media-edit-transport">
            <div className="ui-action-row">
              {split ? (
                <>
                  <output>{t('mediaEdit.parts', parts.length)}</output>
                  <Select
                    size="small"
                    label={t('mediaEdit.parts', parts.length)}
                    value={String(part)}
                    options={parts.map(({ start, end }, i) => ({
                      value: String(i),
                      label: `${i + 1} · ${timeLabel(start)} – ${timeLabel(end)}`,
                    }))}
                    onValueChange={(value) => {
                      const i = Number(value);
                      seek(parts[i].start);
                      setPart(i);
                    }}
                  />
                </>
              ) : (
                <>
                  <label htmlFor={speedId}>{t('mediaEdit.speed')}</label>
                  <Select
                    id={speedId}
                    open={speedOpen}
                    onOpenChange={setSpeedOpen}
                    label={t('mediaEdit.speed')}
                    size="small"
                    value={String(speed)}
                    options={speedOptions}
                    onValueChange={(value) => {
                      resetResult();
                      setSpeed(Number(value));
                    }}
                  />
                  <Select
                    size="small"
                    label={t('mediaEdit.pitch')}
                    options={[
                      { value: 'preserve', label: t('mediaEdit.preservePitch') },
                      { value: 'shift', label: t('mediaEdit.shiftPitch') },
                    ]}
                    value={preservePitch ? 'preserve' : 'shift'}
                    onValueChange={(value) => {
                      resetResult();
                      setPreservePitch(value === 'preserve');
                    }}
                  />
                </>
              )}
            </div>
            <div className="ui-action-row">
              <Button size="small" disabled={!ready} onClick={() => void toggle(edit)}>
                {playing === 'result' ? <PauseIcon /> : <PlayIcon />}
                {t(
                  playing === 'result'
                    ? 'mediaPreview.pause'
                    : split
                      ? 'mediaEdit.auditionPart'
                      : 'mediaEdit.audition',
                )}
              </Button>
              <output>
                {progress !== undefined ? `${progress}%` : `${timeLabel(edit.duration)} · WAV`}
              </output>
            </div>
          </div>
        </div>
      )}
    </EditorShell>
  );
}
