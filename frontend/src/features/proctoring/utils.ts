import type { CheckResult } from "./types";

export const toCheckResult = (faces: number): CheckResult =>
  faces === 0 ? "no_face" : faces === 1 ? "one_face" : "multiple_faces";

export const randomDelayMs = ({ min, max }: { min: number; max: number }, random = Math.random()) =>
  (min + random * (max - min)) * 1000;

/** Formats the time left as m:ss, or how long the break has run over. */
export function formatTimeLeft(endsAt: number, now: number): { text: string; over: boolean } {
  const seconds = Math.ceil((endsAt - now) / 1000);
  const abs = Math.abs(seconds);
  const text = `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
  return { text, over: seconds <= 0 };
}
