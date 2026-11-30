import { describe, it, expect } from "vitest";
import { diffWords } from "../wordDifference";
import { formatDate } from "../formatDate";
import { getTimeDifference } from "../getTimeDifference";

describe("Reviewer Frontend - Utilities & Formatters Module", () => {
  // --- Real-World Scenarios ---
  it("SC-UTIL-001: calculates word-level differences with additions, removals, and unchanged tokens", () => {
    const oldText = "Wheat crop requires 3 irrigations";
    const newText = "Wheat crop requires 4 timely irrigations";

    const diffs = diffWords(oldText, newText);
    expect(diffs.length).toBeGreaterThan(0);

    const removedToken = diffs.find((d) => d.type === "removed");
    const addedToken = diffs.find((d) => d.type === "added");

    expect(removedToken?.value).toBe("3");
    expect(addedToken?.value).toContain("4 timely");
  });

  it("SC-UTIL-002: computes word diff on multilingual Indic text (Hindi)", () => {
    const hindiOld = "धान में तना छेदक के लिए दवा";
    const hindiNew = "धान में तना छेदक और पत्ती लपेटक के लिए दवा";

    const diffs = diffWords(hindiOld, hindiNew);
    const addedToken = diffs.find((d) => d.type === "added");

    expect(addedToken).toBeDefined();
    expect(addedToken?.value).toContain("और पत्ती लपेटक");
  });

  it("SC-UTIL-003: formats standard Date objects into readable locale format via formatDate", () => {
    const dateObj = new Date("2026-11-20T10:30:00.000Z");
    const formatted = formatDate(dateObj);
    expect(formatted).toBeDefined();
    expect(typeof formatted).toBe("string");
    expect(formatted.length).toBeGreaterThan(0);
  });

  // --- Adversarial Edge Cases ---
  it("EC-UTIL-001 [EDGE CASE]: diffWords handles identical strings returning a single 'same' token", () => {
    const text = "Pesticide application guideline 2026";
    const diffs = diffWords(text, text);

    expect(diffs).toHaveLength(1);
    expect(diffs[0].type).toBe("same");
    expect(diffs[0].value).toBe(text);
  });

  it("EC-UTIL-002 [EDGE CASE]: diffWords handles empty string inputs safely", () => {
    // Both empty
    expect(() => diffWords("", "")).not.toThrow();

    // One empty, one filled
    const addedAll = diffWords("", "New text added");
    expect(addedAll.some((d) => d.type === "added")).toBe(true);

    const removedAll = diffWords("Old text removed", "");
    expect(removedAll.some((d) => d.type === "removed")).toBe(true);
  });

  it("EC-UTIL-003 [EDGE CASE]: diffWords with whitespace variations and multiple consecutive spaces", () => {
    const t1 = "Word1   Word2";
    const t2 = "Word1 Word2";

    const diffs = diffWords(t1, t2);
    expect(diffs.length).toBeGreaterThan(0);
    // Should successfully complete without infinite loop
  });

  it("EC-UTIL-004 [EDGE CASE]: getTimeDifference handles same-minute timestamps returning 0m", () => {
    const t1 = "2026-11-28T10:00:10.000Z";
    const t2 = "2026-11-28T10:00:40.000Z";

    expect(getTimeDifference(t1, t2)).toBe("0m");
  });
});
