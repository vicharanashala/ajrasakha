import type { CheckResult } from "./types";

export const toCheckResult = (faces: number): CheckResult =>
  faces === 0 ? "no_face" : faces === 1 ? "one_face" : "multiple_faces";

export const randomDelayMs = ({ min, max }: { min: number; max: number }, random = Math.random()) =>
  (min + random * (max - min)) * 1000;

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
