import { expect, test } from 'vitest';
import { compareMotion } from './sound';

test('无脸、多脸、静止和恒定声能都不给出同步结论', () => {
  const flat = Array<number>(20).fill(0.1);
  const moving = flat.map((_, i) => (i % 3) / 10);
  const tone = flat.map(() => -15);
  expect(
    compareMotion(
      flat.map(() => null),
      tone,
    ),
  ).toEqual({ uncertain: 'insufficient_single_face' });
  expect(
    compareMotion(
      flat,
      moving.map((v) => -50 * v),
    ),
  ).toEqual({ uncertain: 'insufficient_variation' });
  expect(compareMotion(moving, tone)).toEqual({ uncertain: 'insufficient_variation' });
});

test('已知延迟的声能峰值给出带正负方向的候选相关量', () => {
  const mouth = [1, 3, 4, 7, 6, 8, 1, 2, 4, 6, 8, 2, 9, 1, 2, 5, 9, 3, 4, 2].map((v) => v / 20);
  const delayed = [-46, -20, ...mouth.slice(0, -2).map((v) => v * 100 - 60)];
  const { scores } = compareMotion(mouth, delayed);
  expect(scores?.toSorted((a, b) => b.correlation - a.correlation)[0]).toEqual({
    audioLagMs: 200,
    correlation: 1,
  });
});
