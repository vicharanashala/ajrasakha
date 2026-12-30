import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_YEAR_ENDS_AT, NEW_YEAR_STARTS_AT } from "@/config/festive-season";
import { useFestiveSeason } from "./useFestiveSeason";

// An app left open must change over by itself, without a page refresh.
describe("useFestiveSeason", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([
    ["to the New Year design at the changeover", NEW_YEAR_STARTS_AT, "yearend", "newyear"],
    ["off when the theme ends", NEW_YEAR_ENDS_AT, "newyear", undefined],
  ])("switches %s", (_, moment, before, after) => {
    vi.setSystemTime(moment - 3000);
    const { result } = renderHook(() => useFestiveSeason());
    expect(result.current.season?.phase).toBe(before);

    act(() => void vi.advanceTimersByTime(4000));
    expect(result.current.season?.phase).toBe(after);
  });
});
