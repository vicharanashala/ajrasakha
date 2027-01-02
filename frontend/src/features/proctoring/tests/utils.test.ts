import { describe, expect, it } from "vitest";
import { formatDuration, formatTimeLeft, hasCheckInFlag } from "../utils";

describe("formatTimeLeft", () => {
  it("formats the time left and the time over", () => {
    expect(formatTimeLeft(750_000, 0)).toEqual({ text: "12:30", over: false });
    expect(formatTimeLeft(1_000, 500)).toEqual({ text: "0:01", over: false });
    expect(formatTimeLeft(0, 65_000)).toEqual({ text: "1:05", over: true });
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0:00"],
    [65, "1:05"],
    [3_599, "59:59"],
    [3_725, "1:02:05"],
  ])("formats %i seconds", (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});

describe("hasCheckInFlag", () => {
  it("never covers roles for which isBlocked means no access", () => {
    expect(["expert", "moderator", "gate_keeper", "auditor"].every(hasCheckInFlag)).toBe(true);
    expect(["admin", "pae_expert", "tester", "call_agent", undefined].some(hasCheckInFlag)).toBe(false);
  });
});
