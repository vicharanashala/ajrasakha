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
    ['', false, null],
    ['1111', false, null],
    ['11010', false, null],
    ['10100', true, null],
    ['000', true, null],
    ['00000', true, null],
    ['000000', true, 'absent'],
    ['10100000', true, 'absent'],
    ['10100001', false, null],
    ['11112', false, null],
    ['12112', false, 'multiple_people'],
    ['11111xxx', false, null],
  ])('judges %s', (checks, promptPresence, flag) => {
    expect(evaluate(checks as string)).toEqual({promptPresence, flag});
  });
});
