/** The camera is required, so a session cannot start without one. */
export const CAMERA_STATUSES = ['on'] as const;
export const CHECK_RESULTS = [
  'one_face',
  'no_face',
  'multiple_faces',
  'camera_off',
] as const;
export const BREAK_REASONS = ['tea', 'lunch', 'prayer', 'call', 'other'] as const;

/** Phones cannot share their screen, so they are recorded as unsupported instead of locked out. */
export const SCREEN_STATUSES = ['shared', 'unsupported'] as const;

/** How long nobody may be in view before each step. The browser watches live and keeps the time. */
export const ABSENCE_SECONDS = {warning: 30, urgent: 2 * 60, incident: 5 * 60};
/** An open incident gets a new picture this often, up to the maximum, until the person is back. */
export const INCIDENT_PHOTO_INTERVAL_SECONDS = 5 * 60;
export const MAX_INCIDENT_PHOTOS = 12;
export const INCIDENT_PHOTO_RETENTION_DAYS = 7;
/** Incidents are always recorded, but one person gets at most one email in this window. */
export const INCIDENT_EMAIL_COOLDOWN_MS = 30 * 60 * 1000;
/** Base64 length; the browser sends a 640x480 JPEG, which is far smaller. */
export const MAX_PHOTO_LENGTH = 300_000;

export const MAX_BREAK_MINUTES = 60;
export const DAILY_BREAK_LIMIT_MINUTES = 90;
export const BREAK_GRACE_MINUTES = 3;

/** The browser saves what it currently sees at random times in this range. */
export const CHECK_INTERVAL_SECONDS = {min: 60, max: 180};
/** Checks closer together than this are dropped, so two open tabs do not double count. */
export const MIN_CHECK_GAP_MS = 45_000;
export const CHECK_RETENTION_DAYS = 30;
/** The same kind of flag is raised at most once per person in this window. */
export const FLAG_COOLDOWN_MS = 60 * 60 * 1000;
