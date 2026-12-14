import type { ReactNode } from 'react';
import type { TvOutput } from '@comfyshop/api-client';
import { DismissibleDialog, Dialog, DialogClose, DialogContent } from '@comfyshop/ui';
import { SpeakerLoudIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import VideoPlayer from '../../components/media-player';
import { DownloadOriginal } from '../../components/download-original';
import { MediaPreview } from '../../components/media-preview';
import { ResultComparison } from '../../components/result-comparison';
import { useDialogFocus } from '../../components/use-dialog-focus';

type PreviewMaterial =
  | {
      item: Pick<TvOutput, 'media' | 'filename' | 'taskId' | 'outputNodeId' | 'outputSlot'>;
      text?: never;
    }
  | { item?: never; text: string };

export function TvPreviewDialog({
  item,
  text,
  title,
  actions,
  download,
  onClose,
  restoreFocus,
}: PreviewMaterial & {
  title: string;
  actions?: ReactNode;
  download?: boolean;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { titleRef, focusProps } = useDialogFocus(restoreFocus);
  const kind = item?.media.kind ?? 'text';
  const audio = kind === 'audio';
  const fullscreen = kind === 'image' || kind === 'video';
  const comparison = kind === 'image' &&
    item?.taskId &&
    item.outputNodeId &&
    item.outputSlot === 'images' && (
      <ResultComparison
        artifact={{
          media: item.media,
          taskId: item.taskId,
          outputNodeId: item.outputNodeId,
          outputSlot: item.outputSlot,
        }}
      />
    );
  return (
    <DismissibleDialog onClose={onClose}>
      <DialogContent
        size={audio ? 'compact' : fullscreen ? undefined : 'form'}
        data-kind={kind}
        data-fullscreen={fullscreen || undefined}
        {...focusProps}
        className={
          fullscreen
            ? 'tv-preview ui-surface--solid'
            : audio
              ? 'tv-preview ui-glass--above-default'
              : 'tv-preview'
        }
      >
        <header className="compact-dialog-heading">
          {audio && (
            <span className="tv-audio-preview-icon" aria-hidden="true">
              <SpeakerLoudIcon />
            </span>
          )}
          <Dialog.Title
            ref={titleRef}
            tabIndex={-1}
            title={audio || kind === 'text' ? title : undefined}
          >
            {title}
          </Dialog.Title>
          {!audio && (download || actions || comparison) && (
            <div className="dialog-heading-actions">
              {comparison}
              {actions}
              {download && item && <DownloadOriginal compact media={item.media} />}
            </div>
          )}
          <DialogClose label={t('common.close')} size="small" />
        </header>
        {!item ? (
          <section className="text-preview" aria-label={title}>
            <pre tabIndex={0}>{text}</pre>
          </section>
        ) : item.media.video ? (
          <VideoPlayer
            src={item.media.video}
            name={item.filename}
            poster={item.media.src}
            width={item.media.width}
            height={item.media.height}
            autoPlay="sound"
            keyboardScope="dialog"
          />
        ) : (
          <MediaPreview
            media={item.media}
            name={item.filename}
            keyboardScope="dialog"
            audioControls={audio ? 'dialog' : undefined}
          />
        )}
        {audio && (actions || download) && (
          <footer className="dialog-heading-actions tv-audio-preview-actions">
            {actions}
            {download && item && <DownloadOriginal compact media={item.media} />}
          </footer>
        )}
      </DialogContent>
    </DismissibleDialog>
  );
}
