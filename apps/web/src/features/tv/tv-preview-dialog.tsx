import type { ReactNode } from 'react';
import type { Media } from '@comfyshop/api-client';
import { Dialog, DialogClose, DialogContent } from '@comfyshop/ui';
import { SpeakerLoudIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import VideoPlayer from '../../components/media-player';
import { MediaPreview } from '../../components/media-preview';
import { useDialogFocus } from '../../components/use-dialog-focus';

type PreviewMaterial =
  { item: { media: Media; filename: string }; text?: never } | { item?: never; text: string };

export function TvPreviewDialog({
  item,
  text,
  title,
  actions,
  onClose,
  restoreFocus,
}: PreviewMaterial & {
  title: string;
  actions?: ReactNode;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { titleRef, focusProps } = useDialogFocus(restoreFocus);
  const kind = item?.media.kind;
  const audio = kind === 'audio';
  const fullscreen = kind === 'image' || kind === 'video';
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size={audio ? 'compact' : fullscreen ? undefined : 'form'}
        data-kind={kind}
        data-fullscreen={fullscreen || undefined}
        {...focusProps}
        className={audio ? 'tv-preview ui-surface--solid' : 'tv-preview'}
      >
        <header className="compact-dialog-heading">
          {audio && (
            <span className="tv-audio-preview-icon" aria-hidden="true">
              <SpeakerLoudIcon />
            </span>
          )}
          <Dialog.Title ref={titleRef} tabIndex={-1} title={audio ? title : undefined}>
            {title}
          </Dialog.Title>
          {!audio && actions && <div className="dialog-heading-actions">{actions}</div>}
          <DialogClose label={t('common.close')} size="small" />
        </header>
        {!item ? (
          <pre className="tv-linked-text">{text}</pre>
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
        {audio && actions && (
          <footer className="dialog-heading-actions tv-audio-preview-actions">{actions}</footer>
        )}
      </DialogContent>
    </Dialog.Root>
  );
}
