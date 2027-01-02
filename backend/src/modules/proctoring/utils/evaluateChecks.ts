import {CheckResult} from '../interfaces/IProctoring.js';

const WINDOW = 5;
const MIN_ABSENT = 3;
const CONFIRM_ABSENT = 3;
const MIN_MULTIPLE = 2;

/** How many recent checks evaluateChecks needs to see. */
export const CHECKS_TO_EVALUATE = WINDOW + CONFIRM_ABSENT;

export interface CheckEvaluation {
  /** Ask the expert whether they are there. */
  promptPresence: boolean;
  flag: 'absent' | 'multiple_people' | null;
}

const count = (results: CheckResult[], wanted: CheckResult) =>
  results.filter(result => result === wanted).length;

const looksAbsent = (results: CheckResult[]) =>
  count(results.slice(-WINDOW), 'no_face') >= MIN_ABSENT;

/**
 * Judges recent checks together, oldest first, so one bad image never counts against anyone.
 * Absence is flagged only when the expert already looked absent and the next 3 checks also
 * found nobody.
 */
export function evaluateChecks(results: CheckResult[]): CheckEvaluation {
  const promptPresence =
    results[results.length - 1] === 'no_face' && looksAbsent(results);

  const earlier = results.slice(0, -CONFIRM_ABSENT);
  const confirmed = count(results.slice(-CONFIRM_ABSENT), 'no_face') === CONFIRM_ABSENT;
  if (confirmed && looksAbsent(earlier)) {
    return {promptPresence, flag: 'absent'};
  }
  if (count(results.slice(-WINDOW), 'multiple_faces') >= MIN_MULTIPLE) {
    return {promptPresence, flag: 'multiple_people'};
  }
  return {promptPresence, flag: null};
}
