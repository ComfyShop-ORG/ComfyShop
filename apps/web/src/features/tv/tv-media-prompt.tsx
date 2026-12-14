import { memo, useEffect, useRef, useState } from 'react';
import { CopyIcon, Pencil2Icon, PlusIcon, VideoIcon } from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  FieldHelp,
  IconButton,
  RadioGroup,
  TextArea,
  TrackSlider,
} from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { FilmstripFrames } from '../../components/filmstrip-frames';
import VideoPlayer from '../../components/media-player';
import { useNotify } from '../../components/notify';
import { useAction } from '../../components/use-action';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { copyText } from '../../data/clipboard';
import { maxTextLength } from '../../data/read-text-material';
import { timeLabel } from '../media-editor/clip-range';
import { assetEditSource } from '../media-editor/media-edit';
import { SavePromptButton } from '../prompts/prompt-preset-form';
import { captureImage, outputPosition } from './assistant/references';
import { type NodeMediaEdit, useTvEditor } from './tv-context';
import { materialFor, materialLabel } from './tv-graph';
import { type PromptSamples, samplePromptFrames } from './tv-prompt-frames';

const directions = [
  { value: 'full', label: 'tv.describeFull', instruction: 'tv.describeFullInstruction' },
  { value: 'motion', label: 'tv.describeMotion', instruction: 'tv.describeMotionInstruction' },
  { value: 'camera', label: 'tv.describeCamera', instruction: 'tv.describeCameraInstruction' },
  { value: 'style', label: 'tv.describeStyle', instruction: 'tv.describeStyleInstruction' },
] as const;
type Direction = (typeof directions)[number];

function usePromptFrames(src: string | undefined, count: number) {
  const [batch, setBatch] = useState<{ src: string; count: number; samples?: PromptSamples }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!src) return;
    const controller = new AbortController();
    void samplePromptFrames(src, count, controller.signal).then(
      (samples) => {
        if (!controller.signal.aborted) setBatch({ src, count, samples });
      },
      () => {
        if (!controller.signal.aborted) setBatch({ src, count });
      },
    );
    return () => controller.abort();
  }, [src, count, attempt]);
  const current = batch && batch.src === src && batch.count === count ? batch : undefined;
  return {
    samples: current?.samples,
    failed: !!current && !current.samples,
    retry: () => {
      setBatch(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

const VideoSamples = memo(function VideoSamples({
  src,
  name,
  poster,
  frames,
  retry,
}: {
  src: string;
  name: string;
  poster?: string;
  frames?: PromptSamples['frames'];
  retry?: () => void;
}) {
  const preview = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number>();
  function seek(atMs: number) {
    const video = preview.current?.querySelector('video');
    if (!video) return;
    video.pause();
    video.currentTime = atMs / 1000;
    setActive(atMs);
  }
  return (
    <div className="tv-describe-video" ref={preview}>
      <VideoPlayer
        src={src}
        name={name}
        poster={poster}
        onPosition={(ms) => {
          if (active !== undefined && ms !== active) setActive(undefined);
        }}
      />
      {frames ? (
        <div className="tv-describe-frames">
          {frames.map(({ atMs, src }) => {
            const time = timeLabel(atMs / 1000);
            return (
              <Button
                key={atMs}
                variant="ghost"
                aria-label={t('tv.describeFrameAt', time)}
                aria-pressed={active === atMs}
                onClick={() => seek(atMs)}
              >
                <FilmstripFrames frames={[src]} />
                <span>{time}</span>
              </Button>
            );
          })}
        </div>
      ) : (
        <div className="inline-status tv-describe-pending" role={retry ? 'alert' : 'status'}>
          {retry ? t('mediaEdit.frameFailed') : t('tv.describeSampling')}
          {retry && (
            <Button size="small" onClick={retry}>
              {t('app.retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

export function TvMediaPrompt({
  edit,
  restoreFocus,
  save,
}: {
  edit: NodeMediaEdit;
  restoreFocus: () => void;
  save: (text: string, name: string, forVideo: boolean) => void;
}) {
  const { api, state } = useWorkspace();
  const editor = useTvEditor();
  const { titleRef, focusProps } = useDialogFocus(restoreFocus);
  const video = edit.source.kind === 'video' ? edit.source : undefined;
  const duration = video?.media.durationMs || 0;
  const maxFrames = Math.min(50, duration || 50);
  const [count, setCount] = useState(() =>
    Math.min(maxFrames, duration < 6000 ? 4 : duration < 24000 ? 8 : 12),
  );
  // 拖动中只改变读数，松手后再换帧和文本，避免滑杆跟随弹窗高度跳动。
  const [draftCount, setDraftCount] = useState(count);
  const [direction, setDirection] = useState<Direction>(directions[0]);
  const promptKey = direction.value + '/' + count;
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const prompt = prompts[promptKey];
  function setPrompt(text: string) {
    setPrompts((current) => ({ ...current, [promptKey]: text }));
  }
  const notify = useNotify();
  const request = useRef<AbortController | null>(null);
  const action = useAction(t('tv.assistantFailed'), promptKey);
  const node = editor.graph.nodes.find((n) => n.id === edit.id);
  const material = node && materialFor(node, editor.data);
  const label = node && materialLabel(node, material);
  const current = material && 'item' in material ? material.item : undefined;
  const [originalId] = useState(current?.id);
  const item =
    current &&
    current.id === originalId &&
    current.media.kind === edit.source.kind &&
    assetEditSource(current)?.src === edit.source.src
      ? current
      : undefined;
  const available = !!item && state.canUseTvAssistant && editor.editable;
  const { samples, failed, retry } = usePromptFrames(available ? video?.src : undefined, count);
  const ready = available && (!video || (!!samples && draftCount === count));
  const result = prompt?.trim() ?? '';
  const title = t(video ? 'tv.describeVideo' : 'tv.describeImage');
  useEffect(() => () => request.current?.abort(), [available]);

  function savePrompt(forVideo = false) {
    if (available && result) void action.run(() => Promise.resolve(save(result, title, forVideo)));
  }

  async function describe() {
    if (!item || !ready) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    // 仅发送用户当前选中的画面，不携带其他节点、聊天记录、素材 URL 或可执行工具。
    const position = outputPosition(editor.data, edit.id, item.id);
    const visuals = samples
      ? samples.groups.map(({ jpeg, times }) => ({ ref: 1, ...position, jpeg, atMs: times[0] }))
      : [{ ref: 1, ...position, jpeg: await captureImage(item.media, signal) }];
    signal.throwIfAborted();
    let instruction = video
      ? t('tv.describeVideoInstruction', t(direction.instruction))
      : t('tv.describeInstruction');
    if (samples && samples.groups.length < samples.frames.length) {
      const timeline = samples.groups
        .map(({ times }, i) => `${i + 1}. ${times.map((ms) => timeLabel(ms / 1000)).join(', ')}`)
        .join('\n');
      instruction = t('tv.describeFrameGroups', timeline) + '\n' + instruction;
    }
    const response = await api.assistant(
      editor.data.id,
      {
        dialogue: [{ role: 'user', text: instruction }],
        scene: '{}',
        enableTools: false,
        readOnly: true,
        visuals,
      },
      signal,
    );
    signal.throwIfAborted();
    if (!response.text.trim()) throw new Error(t('tv.assistantFailed'));
    setPrompt(response.text);
  }

  const createText = (
    <Button variant="primary" disabled={!available || !result} onClick={() => savePrompt()}>
      <PlusIcon />
      {t('tv.describeSave')}
    </Button>
  );

  return (
    <DialogContent
      size="form"
      className="tv-describe"
      data-video={!!video || undefined}
      {...(video && available ? { 'aria-describedby': undefined } : {})}
      {...focusProps}
    >
      <header className="compact-dialog-heading">
        <div className="ui-field-label">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {title}
          </Dialog.Title>
          {video && (
            <FieldHelp label={t('common.fieldHelp', title)} help={t('tv.describeVideoNotice')} />
          )}
        </div>
        <DialogClose label={t('common.close')} />
      </header>
      {!video && (
        <div className="tv-describe-image">
          {item && edit.source.kind === 'image' && (
            <img src={edit.source.preview ?? edit.source.src} alt="" />
          )}
          <div className="tv-tool-target">
            {item && (
              <span className="tv-locator-entry-label" title={label}>
                {label}
              </span>
            )}
            <Dialog.Description className="form-hint">
              {available
                ? t('tv.describeNotice')
                : t(item ? 'tv.describeUnavailable' : 'tv.assistantChanged')}
            </Dialog.Description>
          </div>
        </div>
      )}
      {video && !available && (
        <Dialog.Description className="form-hint">
          {t(item ? 'tv.describeUnavailable' : 'tv.assistantChanged')}
        </Dialog.Description>
      )}
      {video && available && (
        <>
          <VideoSamples
            src={video.src}
            name={label || video.filename}
            poster={video.preview}
            frames={samples?.frames}
            retry={failed ? retry : undefined}
          />
          <RadioGroup
            className="tv-describe-direction"
            label={t('tv.describeDirection')}
            orientation="horizontal"
            value={direction.value}
            disabled={action.busy}
            options={directions.map(({ value, label }) => ({ value, label: t(label) }))}
            onValueChange={(value) => {
              const next = directions.find((d) => d.value === value);
              if (next) setDirection(next);
            }}
          />
        </>
      )}
      {prompt !== undefined && (
        <TextArea
          aria-label={title}
          value={prompt}
          rows={video ? 4 : 7}
          maxLength={maxTextLength}
          disabled={action.busy}
          onChange={(e) => setPrompt(e.target.value)}
        />
      )}
      {action.error && (
        <p role="alert" className="form-error">
          {action.error}
        </p>
      )}
      <footer className="compact-dialog-footer">
        {video && available && (
          <div className="tv-describe-count">
            <span>{t('tv.describeFrameCount')}</span>
            <TrackSlider
              label={t('tv.describeFrameCount')}
              min={Math.min(2, maxFrames)}
              max={maxFrames}
              value={draftCount}
              onValueChange={setDraftCount}
              onValueCommit={([next]) => setCount(next)}
              onPointerCancel={() => setDraftCount(count)}
              disabled={action.busy || maxFrames < 3}
            />
            <output>{draftCount}</output>
          </div>
        )}
        {prompt === undefined ? (
          <Button
            variant="primary"
            disabled={!ready || action.busy}
            onClick={() => void action.run(describe)}
          >
            {t(action.busy ? 'tv.assistantWait' : 'tv.describeStart')}
          </Button>
        ) : (
          <>
            <SavePromptButton content={result} />
            <IconButton
              label={t('promptEditor.copy')}
              disabled={!result}
              onClick={() =>
                void copyText(result).then((ok) =>
                  notify(t(ok ? 'promptEditor.copied' : 'promptEditor.copyFailed')),
                )
              }
            >
              <CopyIcon />
            </IconButton>
            {video ? (
              <div className="compact-dialog-footer">
                <Button disabled={!available || !result} onClick={() => savePrompt(true)}>
                  <VideoIcon />
                  {t('tv.describeGenerate')}
                </Button>
                {createText}
              </div>
            ) : (
              <>
                <Button
                  disabled={!available || !result}
                  onClick={() =>
                    editor.editMedia({ ...edit, start: { kind: 'inpaint', prompt: result } })
                  }
                >
                  <Pencil2Icon />
                  {t('tv.describeInpaint')}
                </Button>
                {createText}
              </>
            )}
          </>
        )}
      </footer>
    </DialogContent>
  );
}
