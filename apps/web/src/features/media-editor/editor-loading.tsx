import { useState } from 'react';
import {
  Cross2Icon,
  EnterFullScreenIcon,
  ExitFullScreenIcon,
  FileTextIcon,
  ImageIcon,
  ReloadIcon,
  SpeakerLoudIcon,
  VideoIcon,
} from '@radix-ui/react-icons';
import { Button, IconButton, ProgressBar } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import type { EditSource, EditorWindow } from './media-edit';

const icons = { image: ImageIcon, video: VideoIcon, audio: SpeakerLoudIcon, text: FileTextIcon };

export function EditorWindowActions({
  fullscreen,
  setFullscreen,
  close,
  disabled,
}: Pick<EditorWindow, 'fullscreen' | 'setFullscreen'> & { close: () => void; disabled?: boolean }) {
  return (
    <>
      <IconButton
        size="small"
        label={t(fullscreen ? 'workflowDialog.exitFullscreen' : 'workflowDialog.fullscreen')}
        aria-pressed={fullscreen}
        onClick={() => setFullscreen(!fullscreen)}
      >
        {fullscreen ? <ExitFullScreenIcon /> : <EnterFullScreenIcon />}
      </IconButton>
      <IconButton size="small" label={t('common.close')} disabled={disabled} onClick={close}>
        <Cross2Icon />
      </IconButton>
    </>
  );
}

export function EditorLoading({
  source,
  showStatus,
  error,
  retry,
  ...actions
}: {
  source: EditSource;
  showStatus: boolean;
  error?: string;
  retry: () => void;
  close: () => void;
} & Pick<EditorWindow, 'fullscreen' | 'setFullscreen'>) {
  const [previewReady, setPreviewReady] = useState(false);
  const Icon = icons[source.kind];
  const preview = !error && source.kind !== 'text' && source.preview;
  const label = t(source.kind === 'text' ? 'mediaPreview.loadingText' : 'common.loading');
  return (
    <div className="media-edit-loading">
      <div className="media-edit-actions">
        <EditorWindowActions {...actions} />
      </div>
      {(showStatus || error) && (
        <div className="media-edit-load-status">
          {(!preview || !previewReady) && <Icon aria-hidden="true" />}
          {preview && (
            <img
              src={preview}
              decoding="async"
              alt=""
              data-loaded={previewReady}
              onLoad={() => setPreviewReady(true)}
            />
          )}
          {error ? (
            <>
              <span role="alert">{error}</span>
              <Button size="small" onClick={retry}>
                <ReloadIcon />
                {t('app.retry')}
              </Button>
            </>
          ) : (
            <>
              <ProgressBar value={null} label={label} />
              <span aria-hidden="true">{label}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
