import { t } from '../../app/i18n';
import { waitForMedia } from '../../components/wait-for-media';
import type { Box } from '../image-editor/image-edits';
import type { ClipBounds } from './clip-range';

export async function captureFrame(
  video: HTMLVideoElement,
  time: number,
  cancellation: AbortSignal,
) {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(15000)]);
  video.pause();
  if (Math.abs(video.currentTime - time) > 0.00001 || video.seeking) {
    const seeked = waitForMedia(video, 'seeked', signal);
    if (Math.abs(video.currentTime - time) > 0.00001) video.currentTime = time;
    await seeked;
  }
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
    await waitForMedia(video, 'loadeddata', signal);
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  if (!context || !canvas.width || !canvas.height) throw new Error(t('mediaEdit.frameFailed'));
  context.drawImage(video, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(t('mediaEdit.frameFailed')))),
      'image/png',
    ),
  );
}

export async function openVideoInput(src: string, signal: AbortSignal) {
  const { Input, UrlSource, MP4, QTFF, WEBM, MATROSKA } = await import('mediabunny');
  signal.throwIfAborted();
  return new Input({
    source: new UrlSource(src, { getRetryDelay: (attempt) => (attempt < 2 ? 0.5 : null) }),
    formats: [MP4, QTFF, WEBM, MATROSKA],
  });
}

export async function trimVideo(
  src: string,
  [start, end]: ClipBounds,
  signal: AbortSignal,
  progress: (value: number) => void,
  crop?: Box,
) {
  const { Output, BufferTarget, Conversion, Mp4OutputFormat, WebMOutputFormat } =
    await import('mediabunny');
  const input = await openVideoInput(src, signal);
  const dispose = () => input.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    if (!(await input.getPrimaryVideoTrack())) throw new Error(t('mediaEdit.videoUnsupported'));
    for (const format of [new Mp4OutputFormat(), new WebMOutputFormat()]) {
      signal.throwIfAborted();
      const target = new BufferTarget();
      const output = new Output({ format, target });
      const conversion = await Conversion.init({
        input,
        output,
        trim: { start, end },
        video: crop
          ? {
              allowTransformationMetadata: false,
              crop: { left: crop.x, top: crop.y, width: crop.width, height: crop.height },
            }
          : undefined,
        // B 帧和关键帧可能落在选区外，精确裁切不能直接复制这些编码包。
        copy: false,
        showWarnings: false,
      });
      if (
        !conversion.isValid ||
        conversion.discardedTracks.some(({ track }) => track.isAudioTrack() || track.isVideoTrack())
      )
        continue;
      const cancel = () => {
        void conversion.cancel().catch(() => {});
      };
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        conversion.onProgress = progress;
        await conversion.execute();
        if (target.buffer)
          return {
            blob: new Blob([target.buffer], { type: format.mimeType }),
            extension: format.fileExtension,
          };
      } catch (cause) {
        if (signal.aborted) throw cause;
        // 硬件编码器有时在启动后才报告不支持，可继续试 WebM。
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }
    throw new Error(t('mediaEdit.videoUnsupported'));
  } finally {
    signal.removeEventListener('abort', dispose);
    input.dispose();
  }
}
