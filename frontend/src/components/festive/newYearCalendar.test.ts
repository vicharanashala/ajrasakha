import { describe, expect, it } from "vitest";
import { isCalendarDue } from "./newYearCalendar";

describe("isCalendarDue", () => {
  it("never plays before the new year has begun", () => {
    expect(isCalendarDue(new Date(2026, 11, 25, 9), null)).toBe(false);
    expect(isCalendarDue(new Date(2026, 11, 31, 23, 59, 59), null)).toBe(false);
  });

  it("plays from midnight on 1 January, once a day", () => {
    const midnight = new Date(2027, 0, 1, 0, 0, 0);
    expect(isCalendarDue(midnight, null)).toBe(true);
    expect(isCalendarDue(midnight, "2026-12-31")).toBe(true);
    expect(isCalendarDue(midnight, "2027-01-01")).toBe(false);
    expect(isCalendarDue(new Date(2027, 0, 2, 9), "2027-01-01")).toBe(true);
  });
});
