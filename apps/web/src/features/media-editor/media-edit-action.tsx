import {
  lazy,
  Suspense,
  type ComponentType,
  type ReactElement,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Pencil2Icon, ScissorsIcon } from '@radix-ui/react-icons';
import { Dialog, DialogContent, DialogPresence, IconButton, VisuallyHidden } from '@comfyshop/ui';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { EditorLoading } from './editor-loading';
import {
  editorTitle,
  pauseMedia,
  type EditSource,
  type EditDestination,
  type EditorCommands,
  type EditorSession,
} from './media-edit';

const ImageEditor = lazy(() => import('../image-editor/image-editor'));
const VideoEditor = lazy(() => import('./video-editor'));
const AudioEditor = lazy(() => import('./audio-editor'));
const TextEditor = lazy(() => import('./text-editor'));

export function MediaEditContent<Props extends object>({
  source,
  restoreFocus,
  videoTool,
  ...destination
}: EditDestination & {
  source: EditSource;
  restoreFocus?: () => void;
  videoTool?: {
    title: string;
    component: ComponentType<
      EditorSession & { source: Extract<EditSource, { kind: 'video' }> } & Props
    >;
    props: Props;
  };
}) {
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [showStatus, setShowStatus] = useState(false);
  const commands = useRef<EditorCommands>(null);
  const { titleRef, focusProps } = useDialogFocus(restoreFocus);
  // 代码和素材共用一次延迟，快速打开时跳过提示和缩略图请求。
  useEffect(() => {
    const timer = setTimeout(() => setShowStatus(true), 160);
    return () => clearTimeout(timer);
  }, []);
  const loading = (error?: string) => (
    <EditorLoading
      source={source}
      showStatus={showStatus}
      error={error}
      retry={() => setAttempt((n) => n + 1)}
      fullscreen={fullscreen}
      setFullscreen={setFullscreen}
      close={destination.close}
    />
  );
  const props = { ...destination, view: { fullscreen, setFullscreen, commands, loading } };
  let editor;
  switch (source.kind) {
    case 'image':
      editor = <ImageEditor src={source.src} filename={source.filename} {...props} />;
      break;
    case 'video':
      editor = videoTool ? (
        <videoTool.component key={source.src} {...videoTool.props} source={source} {...props} />
      ) : (
        <VideoEditor key={source.src} source={source} {...props} />
      );
      break;
    case 'audio':
      editor = (
        <AudioEditor
          key={source.src}
          durationMs={source.durationMs}
          src={source.src}
          filename={source.filename}
          {...props}
        />
      );
      break;
    case 'text':
      editor = <TextEditor source={source} {...props} />;
      break;
  }
  return (
    <DialogContent
      className="media-edit-dialog"
      data-fullscreen={fullscreen}
      {...focusProps}
      onEscapeKeyDown={(event) => {
        const current = commands.current;
        if (current?.cancelTool) {
          event.preventDefault();
          current.cancelTool();
        } else if (current?.busy && !current.canCancel) {
          event.preventDefault();
        } else if (fullscreen) {
          event.preventDefault();
          setFullscreen(false);
        }
      }}
      onPointerDownOutside={(event) => {
        if (commands.current?.busy) event.preventDefault();
      }}
      onKeyDown={(event) => commands.current?.onKeyDown?.(event)}
    >
      <VisuallyHidden.Root asChild>
        <Dialog.Title ref={titleRef} tabIndex={-1}>
          {videoTool?.title ?? editorTitle(source.kind)}
        </Dialog.Title>
      </VisuallyHidden.Root>
      <VisuallyHidden.Root asChild>
        <Dialog.Description>{source.filename}</Dialog.Description>
      </VisuallyHidden.Root>
      <Suspense key={attempt} fallback={loading()}>
        {editor}
      </Suspense>
    </DialogContent>
  );
}

// 来自浮层的入口在进入编辑器前会卸载，由外部的稳定节点负责恢复焦点。
export type EditorLauncher = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocus: () => void;
};

export function MediaEditAction({
  source,
  disabled,
  trigger,
  launcher,
  ...destination
}: Omit<EditDestination, 'close'> & {
  source?: EditSource;
  disabled?: boolean;
  trigger?: ReactElement;
  launcher?: EditorLauncher;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  if (!source) return null;
  const open = launcher?.open ?? localOpen;
  const setOpen = launcher?.onOpenChange ?? setLocalOpen;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {!launcher && (
        <Dialog.Trigger asChild>
          {trigger ?? (
            <IconButton
              disabled={disabled}
              responsiveLabel
              label={editorTitle(source.kind)}
              onClick={(event) => pauseMedia(event.currentTarget.closest('[role="dialog"]'))}
            >
              {source.kind === 'text' ? <ScissorsIcon /> : <Pencil2Icon />}
            </IconButton>
          )}
        </Dialog.Trigger>
      )}
      <DialogPresence>
        {open && (
          <MediaEditContent
            source={source}
            restoreFocus={launcher?.restoreFocus}
            {...destination}
            close={() => setOpen(false)}
          />
        )}
      </DialogPresence>
    </Dialog.Root>
  );
}
