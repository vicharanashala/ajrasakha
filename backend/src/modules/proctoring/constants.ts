/** The camera is required, so a session cannot start without one. */
export const CAMERA_STATUSES = ['on'] as const;
export const CHECK_RESULTS = [
  'one_face',
  'no_face',
  'multiple_faces',
  'camera_off',
] as const;
export const BREAK_REASONS = ['tea', 'lunch', 'prayer', 'call', 'other'] as const;

export const MAX_BREAK_MINUTES = 60;
export const DAILY_BREAK_LIMIT_MINUTES = 90;
export const BREAK_GRACE_MINUTES = 3;

/** The browser waits a random time in this range between checks. */
export const CHECK_INTERVAL_SECONDS = {min: 60, max: 180};
/** Checks closer together than this are dropped, so two open tabs do not double count. */
export const MIN_CHECK_GAP_MS = 45_000;
export const CHECK_RETENTION_DAYS = 30;
/** The same kind of flag is raised at most once per person in this window. */
export const FLAG_COOLDOWN_MS = 60 * 60 * 1000;
