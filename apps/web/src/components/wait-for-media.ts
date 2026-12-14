export function waitForMedia(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function cleanup() {
      video.removeEventListener(event, done);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
    }
    function done() {
      cleanup();
      resolve();
    }
    function fail() {
      cleanup();
      reject(
        signal.reason instanceof Error ? signal.reason : new Error(video.error?.message || event),
      );
    }
    if (signal.aborted) fail();
    else {
      video.addEventListener(event, done);
      video.addEventListener('error', fail);
      signal.addEventListener('abort', fail);
    }
  });
}
