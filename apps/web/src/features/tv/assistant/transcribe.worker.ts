import { env, pipeline } from '@huggingface/transformers';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';

// 推理和模型文件均留在当前站点。浏览器只把转写结果作为证据提供给助手。
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/assistant-models/';
env.useWasmCache = false;
const runtime = env.backends.onnx.wasm!;
runtime.numThreads = 1;
runtime.wasmPaths = {
  mjs: new URL(mjs, self.location.href).href,
  wasm: new URL(wasm, self.location.href).href,
};

self.onmessage = async ({ data }: { data: { samples: Float32Array; language?: string } }) => {
  try {
    const asr = await pipeline('automatic-speech-recognition', 'whisper-tiny', {
      device: 'wasm',
      dtype: 'q8',
    });
    const { text, chunks } = await asr(data.samples, {
      language: data.language,
      task: 'transcribe',
      return_timestamps: true,
    });
    self.postMessage({ text, chunks });
  } catch {
    self.postMessage(null);
  }
};
