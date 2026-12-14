import { DownloadIcon } from '@radix-ui/react-icons';
import type { Media } from '@comfyshop/api-client';
import { Button, IconButton } from '@comfyshop/ui';
import { t } from '../app/i18n';
import { mediaUrl } from '../data/media-url';

export function DownloadOriginal({ media, compact = false }: { media: Media; compact?: boolean }) {
  const href = mediaUrl(media.video || media.src, 'download', 'true');
  if (compact)
    return (
      <IconButton asChild label={t('artifactCollection.downloadOriginal')}>
        <a href={href} download>
          <DownloadIcon />
        </a>
      </IconButton>
    );
  return (
    <Button size="small" asChild>
      <a href={href} download>
        <DownloadIcon />
        {t('artifactCollection.downloadOriginal')}
      </a>
    </Button>
  );
}
