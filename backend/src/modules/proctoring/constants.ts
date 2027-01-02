/** The camera is required, so a session cannot start without one. */
export const CAMERA_STATUSES = ['on'] as const;
export const BREAK_REASONS = ['tea', 'lunch', 'prayer', 'call', 'other'] as const;

/** Phones cannot share their screen, so they are recorded as unsupported instead of locked out. */
export const SCREEN_STATUSES = ['shared', 'unsupported'] as const;

/** How long nobody may be in view before each step. The browser watches live and keeps the time. */
export const ABSENCE_SECONDS = {warning: 30, urgent: 2 * 60, incident: 5 * 60};
/** While someone stays away, the browser confirms it this often. */
export const INCIDENT_CONFIRM_SECONDS = 60;

export const MAX_BREAK_MINUTES = 60;
export const DAILY_BREAK_LIMIT_MINUTES = 90;
