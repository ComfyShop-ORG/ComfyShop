import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// 将锁定版本的模型随网页打包，供工作区离线推理。
const directory = new URL('../src/features/image-editor/.mask-models/', import.meta.url);
const speech = new URL('../public/assistant-models/whisper-tiny/', import.meta.url);
const models = [
  {
    repo: 'MediaPipe-InteractiveSegmenter-MagicTouch',
    revision: '61de3ef0dcf18e1ad21636bb206439dff5cf516d',
    file: 'interactive_segmentation.task',
    sha256: '38431bc66b883404e8397f74c3579404315b9b52b04a46c6346fe906a7309b03',
  },
  {
    repo: 'MediaPipe-ImageSegmenter-Selfie-Multiclass',
    revision: 'c7b7e9e0f1e73c10a12114379077b5257e60c25c',
    file: 'selfie_multiclass_256x256.tflite',
    sha256: 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0',
  },
  {
    file: 'face_landmarker.task',
    base: new URL('../src/features/tv/assistant/.models/', import.meta.url),
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  },
  ...Object.entries({
    'config.json': '46aeea0a406afbeb563fc8e59ca10609203df4299af6a83f73752fef369efd2d',
    'generation_config.json': 'f5c67e5a4f7102f8cb4d058bc95da276bbc19eeec997267c3bb0f25ef68facd1',
    'onnx/decoder_model_merged_quantized.onnx':
      '25e807a962b6349356d0ea5d0dfe530b7e5bf0e2a484aeca0359d03143faddd3',
    'onnx/encoder_model_quantized.onnx':
      '2af4a414ca47aa30f61246017e5fe82b0a8d229281d1255ba666a2a7f6b84d19',
    'preprocessor_config.json': 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
    'tokenizer.json': '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
    'tokenizer_config.json': '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce',
  }).map(([file, sha256]) => ({
    file,
    sha256,
    base: speech,
    url: `https://huggingface.co/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7/${file}?download=true`,
  })),
];

async function verified(path, expected) {
  try {
    const bytes = await readFile(path);
    if (createHash('sha256').update(bytes).digest('hex') === expected) return bytes;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function publish(destination, bytes) {
  await mkdir(new URL('.', destination), { recursive: true });
  const temporary = new URL(`${destination.href}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function download(url, file) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      await response.body?.cancel();
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    } catch (error) {
      const retryable = !error.status || [408, 429].includes(error.status) || error.status >= 500;
      if (!retryable || attempt >= 2) {
        throw new Error(
          `无法下载 ${file}。请检查网络或使用 COMFYSHOP_MODEL_CACHE 提供已校验的文件。`,
          { cause: error },
        );
      }
      await delay(1000 * 2 ** attempt);
    }
  }
}

/** 共享缓存按摘要存储。构建目录、缓存和网络的内容都必须通过同一份校验。 */
export async function prepare({ repo, revision, file, sha256, url, base = directory }, env) {
  const destination = new URL(file, base);
  const cache =
    env.COMFYSHOP_MODEL_CACHE && pathToFileURL(resolve(env.COMFYSHOP_MODEL_CACHE, sha256));
  const local = await verified(destination, sha256);
  if (local && !cache) return;
  const cached = cache && (await verified(cache, sha256));
  let bytes = local || cached;
  if (!bytes) {
    if (env.COMFYSHOP_MODEL_OFFLINE === '1')
      throw new Error(`缺失或损坏的离线模型 ${file}（SHA-256 ${sha256}）`);
    url ??= `https://huggingface.co/litert-community/${repo}/resolve/${revision}/${file}?download=true`;
    bytes = await download(url, file);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256)
      throw new Error(`模型校验失败 ${file}`);
  }
  if (cache && !cached) await publish(cache, bytes);
  if (!local) await publish(destination, bytes);
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  await Promise.all(models.map((model) => prepare(model, process.env)));
}
