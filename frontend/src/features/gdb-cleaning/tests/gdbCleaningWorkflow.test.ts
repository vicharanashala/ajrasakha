import { describe, it, expect, vi } from "vitest";
import { humanize, CHECK_NAMES } from "../utils";
import { toQueryRange, dayString, PRESETS } from "../dateRange";
import * as apiFetchMod from "@/hooks/api/api-fetch";
import { gdbCleaningService } from "@/hooks/services/gdbCleaningService";

describe("Reviewer Frontend - Golden Dataset (GDB) Cleaning & Staging Module", () => {
  // --- Real-World Scenarios ---
  it("SC-GDB-001: converts snake_case GDB cleaning flag names into humanized readable labels", () => {
    expect(humanize("banned_chemical")).toBe("Banned chemical");
    expect(humanize("uniformity_of_dose")).toBe("Uniformity of dose");
    expect(humanize("query_properly_answered")).toBe("Query properly answered");
    expect(humanize("private_product_name")).toBe("Private product name");
  });

  it("SC-GDB-002: verifies all 13 CIBRC and agronomic quality check flags exist in registry", () => {
    expect(CHECK_NAMES).toHaveLength(13);
    expect(CHECK_NAMES).toContain("banned_chemical");
    expect(CHECK_NAMES).toContain("restricted_chemical");
    expect(CHECK_NAMES).toContain("source_fidelity");
    expect(CHECK_NAMES).toContain("page_number_present");
    expect(CHECK_NAMES).toContain("officer_name");
  });

  it("SC-GDB-003: converts valid ISO date ranges into ISO start/end query boundaries", () => {
    const range = toQueryRange({ start: "2026-11-01", end: "2026-11-20" });
    expect(range.from).toBeDefined();
    expect(range.to).toBeDefined();
    expect(new Date(range.from!).getTime()).toBeLessThan(new Date(range.to!).getTime());
  });

  it("SC-GDB-004: formats date object into yyyy-mm-dd format via dayString", () => {
    const d = new Date(2026, 10, 28); // Month is 0-indexed, 10 = Nov
    expect(dayString(d)).toBe("2026-11-28");
  });

  // --- Adversarial Edge Cases ---
  it("EC-GDB-001 [EDGE CASE]: toQueryRange returns empty object when start date is after end date", () => {
    // Inverted date range (start > end)
    const inverted = toQueryRange({ start: "2026-11-28", end: "2026-11-01" });
    expect(inverted).toEqual({});
  });

  it("EC-GDB-002 [EDGE CASE]: toQueryRange returns empty object for malformed or non-date strings", () => {
    expect(toQueryRange({ start: "invalid-date", end: "2026-11-28" })).toEqual({});
    expect(toQueryRange({ start: "", end: "2026-11-28" })).toEqual({});
    expect(toQueryRange({ start: "2026-11-01", end: "" })).toEqual({});
  });

  it("EC-GDB-003 [EDGE CASE]: humanize safely formats single word and empty strings without exception", () => {
    expect(humanize("")).toBe("");
    expect(humanize("pesticide")).toBe("Pesticide");
  });

  it("EC-GDB-004 [EDGE CASE]: verifies 'All time' preset yields empty range without throwing", () => {
    const allTimePreset = PRESETS.find((p) => p.label === "All time");
    expect(allTimePreset).toBeDefined();
    const range = allTimePreset!.range();
    expect(range).toEqual({ start: "", end: "" });
    expect(toQueryRange(range)).toEqual({});
  });

  it("SC-GDB-005: draftFromLibrary requests with 450000ms (7.5 min) timeout to match backend drafting budget", async () => {
    const spy = vi.spyOn(apiFetchMod, "apiFetch").mockResolvedValue({
      answer: "Draft answer",
      citations: [],
    } as any);

    const res = await gdbCleaningService.draftFromLibrary("ans-75");
    expect(res.answer).toBe("Draft answer");
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("/gdb-cleaning/ans-75/draft"),
      { method: "POST" },
      450000,
    );
    spy.mockRestore();
  });
});
