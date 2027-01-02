import {CheckResult} from '../interfaces/IProctoring.js';

/** How many recent checks seesMultiplePeople needs. */
export const CHECKS_TO_EVALUATE = 5;
const MIN_MULTIPLE = 2;

/** Judges recent checks together, so one person walking past never counts against anyone. */
export const seesMultiplePeople = (results: CheckResult[]): boolean =>
  results.slice(-CHECKS_TO_EVALUATE).filter(result => result === 'multiple_faces').length >=
  MIN_MULTIPLE;
