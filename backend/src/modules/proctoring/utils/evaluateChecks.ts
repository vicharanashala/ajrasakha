import {MISSED_CHECKS_FOR_INCIDENT} from '../constants.js';
import {CheckResult} from '../interfaces/IProctoring.js';

const WINDOW = 5;
const MIN_MULTIPLE = 2;

/** How many recent checks evaluateChecks needs to see. */
export const CHECKS_TO_EVALUATE = Math.max(WINDOW, MISSED_CHECKS_FOR_INCIDENT + 1);

export interface CheckEvaluation {
  /** How many of the newest checks in a row found nobody. */
  missedChecks: number;
  flag: 'absent' | 'multiple_people' | null;
}

/**
 * Judges recent checks together, oldest first, so one bad image never counts against anyone.
 * Each absence is flagged once, at the moment it reaches the limit.
 */
export function evaluateChecks(results: CheckResult[]): CheckEvaluation {
  const lastSeen = results.findLastIndex(result => result !== 'no_face');
  const missedChecks = results.length - 1 - lastSeen;
  if (missedChecks === MISSED_CHECKS_FOR_INCIDENT) return {missedChecks, flag: 'absent'};

  const multiple = results.slice(-WINDOW).filter(result => result === 'multiple_faces').length;
  return {missedChecks, flag: multiple >= MIN_MULTIPLE ? 'multiple_people' : null};
}
