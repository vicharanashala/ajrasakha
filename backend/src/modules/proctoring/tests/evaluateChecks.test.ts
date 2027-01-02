import {describe, expect, it} from 'vitest';
import {CheckResult} from '../interfaces/IProctoring.js';
import {evaluateChecks} from '../utils/evaluateChecks.js';

const codes: Record<string, CheckResult> = {
  '1': 'one_face',
  '0': 'no_face',
  '2': 'multiple_faces',
  x: 'camera_off',
};
const evaluate = (checks: string) => evaluateChecks([...checks].map(code => codes[code]));

describe('evaluateChecks', () => {
  it.each([
    ['', 0, null],
    ['1111', 0, null],
    ['1110', 1, null],
    ['1100', 2, null],
    ['1000', 3, 'absent'],
    ['000', 3, 'absent'],
    ['10000', 4, null],
    ['00000', 5, null],
    ['00010', 1, null],
    ['10001', 0, null],
    ['0x0', 1, null],
    ['11112', 0, null],
    ['12112', 0, 'multiple_people'],
  ])('judges %s', (checks, missedChecks, flag) => {
    expect(evaluate(checks as string)).toEqual({missedChecks, flag});
  });
});
