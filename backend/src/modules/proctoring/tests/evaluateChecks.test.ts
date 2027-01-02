import {describe, expect, it} from 'vitest';
import {CheckResult} from '../interfaces/IProctoring.js';
import {seesMultiplePeople} from '../utils/evaluateChecks.js';

const codes: Record<string, CheckResult> = {
  '1': 'one_face',
  '0': 'no_face',
  '2': 'multiple_faces',
  x: 'camera_off',
};

describe('seesMultiplePeople', () => {
  it.each([
    ['', false],
    ['11112', false],
    ['12112', true],
    ['2x0x2', true],
    ['2111112', false],
  ])('judges %s', (checks, expected) => {
    expect(seesMultiplePeople([...checks].map(code => codes[code]))).toBe(expected);
  });
});
