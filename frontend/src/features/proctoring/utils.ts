const ROLES_WITH_CHECK_IN_FLAG = ["expert", "moderator", "gate_keeper", "auditor"];

/**
 * For these roles isBlocked means "checked out". For every other role it means the account may not
 * log in at all, so it must never be changed by a check-out.
 */
export const hasCheckInFlag = (role?: string) =>
  role !== undefined && ROLES_WITH_CHECK_IN_FLAG.includes(role);

/** Formats whole seconds as m:ss, or h:mm:ss from one hour. */
export function formatDuration(seconds: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = pad(seconds % 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${rest}` : `${minutes}:${rest}`;
}

/** Formats the time left like formatDuration, or how long the break has run over. */
export function formatTimeLeft(endsAt: number, now: number): { text: string; over: boolean } {
  const seconds = Math.ceil((endsAt - now) / 1000);
  return { text: formatDuration(Math.abs(seconds)), over: seconds <= 0 };
}
