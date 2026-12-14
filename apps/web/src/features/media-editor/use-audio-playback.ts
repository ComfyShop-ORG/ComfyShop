import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../app/i18n';
import type { createAudioEdit } from './audio-edit';

type Playback = 'original' | 'result';
type AudioEdit = ReturnType<typeof createAudioEdit>;

export function useAudioPlayback(buffer?: AudioBuffer) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState<Playback>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  const resume = useRef<{ edit: AudioEdit; offset: number } | null>(null);
  const active = useRef<{
    edit?: AudioEdit;
    stop: () => void;
    sourceTime: () => number;
    elapsed: () => number;
  } | null>(null);
  useEffect(() => () => active.current?.stop(), []);

  const stop = useCallback(() => {
    active.current?.stop();
    active.current = null;
    resume.current = null;
    setProgress(undefined);
    setPlaying(undefined);
    setError('');
  }, []);
  function currentTime() {
    return active.current?.sourceTime() ?? position;
  }
  function seek(time: number) {
    stop();
    setPosition(time);
  }
  function pause() {
    const session = active.current;
    if (!session) return;
    const offset = session.elapsed();
    seek(session.sourceTime());
    if (session.edit && offset < session.edit.duration)
      resume.current = { edit: session.edit, offset };
  }
  function resetResult() {
    if (playing !== 'original') stop();
  }

  function toggleCurrent() {
    if (active.current) pause();
    else void toggle(resume.current?.edit);
  }
  async function toggle(edit?: AudioEdit) {
    if (!buffer) return;
    const kind = edit ? 'result' : 'original';
    if (playing === kind) {
      pause();
      return;
    }
    const time = currentTime();
    const offset = edit
      ? (resume.current?.offset ?? 0)
      : time >= buffer.duration - 0.001
        ? 0
        : time;
    stop();
    const controller = new AbortController();
    const { signal } = controller;
    try {
      const ctx = new AudioContext();
      let frame = 0;
      let begin: number | undefined = undefined;
      const elapsed = () => offset + (begin === undefined ? 0 : ctx.currentTime - begin);
      const sourceTime = () =>
        edit ? edit.sourceTime(elapsed()) : Math.min(elapsed(), buffer.duration);
      active.current = {
        edit,
        elapsed,
        sourceTime,
        stop() {
          controller.abort();
          cancelAnimationFrame(frame);
          void ctx.close();
        },
      };
      setPlaying(kind);
      await ctx.resume();
      signal.throwIfAborted();
      const samples = edit
        ? await edit.render(signal, (value) => setProgress(Math.round(value * 100)))
        : buffer;
      signal.throwIfAborted();
      setProgress(undefined);
      const source = ctx.createBufferSource();
      source.buffer = samples;
      source.connect(ctx.destination);
      begin = ctx.currentTime;
      source.start(begin, offset);
      function tick() {
        if (signal.aborted) return;
        setPosition(sourceTime());
        if (elapsed() >= samples.duration) stop();
        else frame = requestAnimationFrame(tick);
      }
      tick();
    } catch {
      if (!signal.aborted) {
        stop();
        setError(t('mediaPreview.audioUnavailable'));
      }
    }
  }
  return {
    position,
    playing,
    progress,
    error,
    currentTime,
    toggle,
    toggleCurrent,
    seek,
    pause,
    stop,
    resetResult,
  };
}
