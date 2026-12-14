import { RateTransposer, Stretch } from '@soundtouchjs/core';

const blockFrames = 4096;

// 每段单独处理，切点外的采样不会参与重叠或插值。静音段由目标缓冲区留空。
export async function changeAudioSpeed(
  source: AudioBuffer,
  target: AudioBuffer,
  { from, to, outFrom, outTo }: { from: number; to: number; outFrom: number; outTo: number },
  speed: number,
  preservePitch: boolean,
  signal: AbortSignal,
  progress?: (value: number) => void,
) {
  const { sampleRate, numberOfChannels } = source;
  const block = new Float32Array(blockFrames * 2);
  let lastYield = performance.now();
  // 处理器使用交错立体声，单声道在输入端复制，输出仍保留原声道数。
  for (let channel = 0; channel < numberOfChannels; channel += 2) {
    const right = Math.min(channel + 1, numberOfChannels - 1);
    const leftIn = source.getChannelData(channel);
    const rightIn = source.getChannelData(right);
    const leftOut = target.getChannelData(channel);
    const rightOut = target.getChannelData(right);
    const processor = preservePitch
      ? new Stretch({ sampleRate, createBuffers: true })
      : new RateTransposer({ createBuffers: true });
    if (processor instanceof Stretch) processor.tempo = speed;
    else processor.rate = speed;

    const input = processor.inputBuffer!;
    const output = processor.outputBuffer!;
    let written = outFrom;
    for (let offset = from; written < outTo; offset += blockFrames) {
      signal.throwIfAborted();
      // 补零排出最后一个分析窗口，仅取计划内的采样数。
      if (offset > to + sampleRate) throw new Error('audio');
      const count = Math.max(0, Math.min(blockFrames, to - offset));
      for (let i = 0; i < count; i++) {
        block[i * 2] = leftIn[offset + i];
        block[i * 2 + 1] = rightIn[offset + i];
      }
      block.fill(0, count * 2);
      input.putSamples(block, 0, blockFrames);
      processor.process();
      while (output.frameCount && written < outTo) {
        const frames = Math.min(blockFrames, output.frameCount, outTo - written);
        output.extract(block, 0, frames);
        output.receive(frames);
        for (let i = 0; i < frames; i++) {
          leftOut[written + i] = block[i * 2];
          rightOut[written + i] = block[i * 2 + 1];
        }
        written += frames;
      }
      if (performance.now() - lastYield > 16) {
        const fraction =
          (channel + (2 * (written - outFrom)) / (outTo - outFrom)) /
          (numberOfChannels + (numberOfChannels % 2));
        progress?.((outFrom + fraction * (outTo - outFrom)) / target.length);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
  }
}
