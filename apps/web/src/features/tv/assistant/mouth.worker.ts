import { FaceLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import modelAssetPath from './.models/face_landmarker.task?url';

self.onmessage = async ({ data: frames }: MessageEvent<string[]>) => {
  try {
    const detector = await FaceLandmarker.createFromOptions(
      { wasmLoaderPath, wasmBinaryPath },
      {
        baseOptions: { modelAssetPath, delegate: 'CPU' },
        numFaces: 2,
      },
    );
    const gaps: (number | null)[] = [];
    for (const frame of frames) {
      const image = await createImageBitmap(await (await fetch(frame)).blob());
      const faces = detector.detect(image).faceLandmarks;
      const { width, height } = image;
      image.close();
      // 零张脸或多张脸时不猜测说话者。用嘴宽归一化，减少远近变化的影响。
      if (faces.length !== 1) {
        gaps.push(null);
        continue;
      }
      const points = faces[0];
      const span = (a: number, b: number) =>
        Math.hypot(width * (points[a].x - points[b].x), height * (points[a].y - points[b].y));
      const size = span(61, 291);
      gaps.push(size > 1 ? Math.round((1000 * span(13, 14)) / size) / 1000 : null);
    }
    detector.close();
    self.postMessage(gaps);
  } catch {
    self.postMessage(null);
  }
};
