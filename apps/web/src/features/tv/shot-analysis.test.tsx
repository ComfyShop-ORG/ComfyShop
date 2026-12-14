import { test, expect } from 'vitest';
import { readShotResult } from './shot-analysis';
import {
  cutDetector,
  frameIndex,
  newShot,
  overviewFrames,
  shotFrames,
  shotSamples,
} from './shot-detection';

test('慢慢变亮不拆镜，保留只出现一帧的异色短切', () => {
  const detect = cutDetector();
  const pixel = (red: number, green = red, blue = red) =>
    new Uint8ClampedArray([red, green, blue, 255]);
  for (let i = 0; i < 200; i += 4) expect(detect(pixel(i))).toBe(false);
  expect(detect(pixel(0, 0, 255))).toBe(true);
  expect(detect(pixel(196))).toBe(true);
  expect(detect(pixel(196))).toBe(false);
});

test('按可变帧率时间定位，取样不跨越下一镜的切点', () => {
  const times = [0, 0.018, 0.064, 0.107, 0.15, 0.23];
  const scan = { sampled: false, times };
  expect(frameIndex(times, 0.0639)).toBe(1);
  expect(frameIndex(times, 0.064)).toBe(2);
  const shot = newShot(0.018, 0.23, '');
  const timesInShot = shotSamples(shot, scan).map(
    (r) => 1000 * (shot.start + r * (shot.end - shot.start)),
  );
  expect(timesInShot).toEqual([expect.closeTo(41), expect.closeTo(85.5), expect.closeTo(190)]);
  expect(shotSamples(newShot(0, 0.018, ''), scan)).toEqual([0.5]);
  expect(shotSamples(newShot(0.02, 0.06, ''), { ...scan, sampled: true })).toEqual([0.1, 0.5, 0.9]);
});

test('按原镜号匹配乱序分析，拒绝重号、缺镜和多余响应', () => {
  const note = (id: number) => ({ id, text: '镜' + id });
  const parse = (...ids: number[]) => readShotResult(JSON.stringify(ids.map(note)), [2, 5]);
  expect(parse(5, 2).get(2)).toBe('镜2');
  expect(() => parse(2, 2)).toThrow();
  expect(() => parse(2, 3)).toThrow();
  expect(() => parse(2)).toThrow();
  expect(() => parse(2, 5, 8)).toThrow();
});

test('全片覆盖每个切点，逐帧和首中尾预览保留单帧及双帧短镜', () => {
  const times = [0, 0.018, 0.064, 0.107, 0.15, 0.23, 0.3, 0.45, 0.5];
  const shots = [newShot(0, 0.018, ''), newShot(0.018, 0.107, ''), newShot(0.107, 0.54, '')];
  const scan = { times, shots, sampled: false };
  expect(overviewFrames(scan, 1)).toEqual([0, 0.018, 0.107]);
  expect(overviewFrames(scan, 100)).toEqual(times);
  expect(shots.map((s) => shotFrames(s, times).previews)).toEqual([
    [0],
    [0.018, 0.064],
    [0.107, 0.23, 0.5],
  ]);
  const irregular = shotFrames(newShot(0.04, 0.15, ''), times);
  expect(Array.from({ length: irregular.count }, (_, i) => irregular.at(i))).toEqual([
    0.04, 0.064, 0.107,
  ]);
});
