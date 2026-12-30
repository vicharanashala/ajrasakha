import { describe, expect, it } from "vitest";
import {
  NEW_YEAR_ENDS_AT,
  NEW_YEAR_SEASONS,
  NEW_YEAR_STARTS_AT,
  YEAR_END_STARTS_AT,
  getActiveFestiveSeason,
  parseFestiveThemeMode,
} from "./festive-season";
import { splitCountdown } from "@/utils/festiveGreeting";

const phaseAt = (time: number) => getActiveFestiveSeason(new Date(time), "auto")?.phase;
const ist = (time: string) => Date.parse(`${time}+05:30`);

describe("New Year season", () => {
  // Fails on purpose if a test time is left in NEW_YEAR_STARTS_AT.
  it("changes over at midnight IST on 1 January", () => {
    expect(NEW_YEAR_STARTS_AT).toBe(ist("2027-01-01T00:00:00"));
  });

  it.each([
    ["before the year end design", YEAR_END_STARTS_AT - 1, undefined],
    ["when the year end design starts", YEAR_END_STARTS_AT, "yearend"],
    ["one millisecond before the changeover", NEW_YEAR_STARTS_AT - 1, "yearend"],
    ["at the changeover", NEW_YEAR_STARTS_AT, "newyear"],
    ["in the last millisecond", NEW_YEAR_ENDS_AT - 1, "newyear"],
    ["after the theme ends", NEW_YEAR_ENDS_AT, undefined],
  ])("%s", (_, time, phase) => {
    expect(phaseAt(time)).toBe(phase);
  });

  it("shows the year end design on 30 December", () => {
    expect(phaseAt(ist("2026-12-30T12:00:00"))).toBe("yearend");
  });

  it("shares one id across both phases so the user's choice carries over", () => {
    expect(NEW_YEAR_SEASONS.yearend.id).toBe(NEW_YEAR_SEASONS.newyear.id);
  });

  it("can be forced on or switched off with the env value", () => {
    const summer = new Date(ist("2026-06-01T12:00:00"));
    expect(getActiveFestiveSeason(summer, parseFestiveThemeMode("YearEnd"))?.phase).toBe("yearend");
    expect(getActiveFestiveSeason(summer, parseFestiveThemeMode("newyear"))?.phase).toBe("newyear");
    expect(getActiveFestiveSeason(new Date(NEW_YEAR_STARTS_AT), "off")).toBeNull();
  });

  it("counts more than 24 hours on 30 December", () => {
    const secondsLeft = (ist("2027-01-01T00:00:00") - ist("2026-12-30T13:00:00")) / 1000;
    expect(splitCountdown(secondsLeft)).toEqual({ hours: 35, minutes: 0, seconds: 0 });
  });
});
