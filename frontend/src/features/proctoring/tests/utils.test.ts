import { describe, expect, it } from "vitest";
import { formatTimeLeft, randomDelayMs, toCheckResult } from "../utils";

describe("proctoring utils", () => {
  it("turns a face count into a check result", () => {
    expect([0, 1, 2, 3].map(toCheckResult)).toEqual([
      "no_face",
      "one_face",
      "multiple_faces",
      "multiple_faces",
    ]);
  });

  it("keeps the delay between checks inside the allowed range", () => {
    expect(randomDelayMs({ min: 60, max: 180 }, 0)).toBe(60_000);
    expect(randomDelayMs({ min: 60, max: 180 }, 1)).toBe(180_000);
  });

  it("formats the time left and the time over", () => {
    expect(formatTimeLeft(750_000, 0)).toEqual({ text: "12:30", over: false });
    expect(formatTimeLeft(1_000, 500)).toEqual({ text: "0:01", over: false });
    expect(formatTimeLeft(0, 65_000)).toEqual({ text: "1:05", over: true });
  });
});
