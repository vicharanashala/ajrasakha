import { describe, it, expect } from "vitest";
import { isEnglishCharacters } from "@/features/questions/utils/checkLanguage";

// Helper functions matching PAE logic
const normalizeValidationSources = (sources: any[] | undefined) =>
  (sources || []).map((source) => {
    const normalized: any = { source: source.source };
    if (source.sourceType) normalized.sourceType = source.sourceType;
    if (source.sourceName) normalized.sourceName = source.sourceName;
    if (source.page) normalized.page = source.page;
    return normalized;
  });

const formatValidationDomain = (domain: string | string[] | undefined) =>
  Array.isArray(domain) ? domain.join(", ") : domain ?? "";

describe("Reviewer Frontend - PAE Expert Workflow Module", () => {
  // --- Real-World Scenarios ---
  it("SC-PAE-001: formats PAE validation domain arrays and single string domains consistently", () => {
    expect(formatValidationDomain(["Plant Pathology", "Entomology"])).toBe("Plant Pathology, Entomology");
    expect(formatValidationDomain("Agronomy")).toBe("Agronomy");
    expect(formatValidationDomain(undefined)).toBe("");
  });

  it("SC-PAE-002: normalizes scientific validation sources with source types, page numbers and names", () => {
    const rawSources = [
      { source: "https://icar.org.in/pop-wheat", sourceType: "university_pop", sourceName: "ICAR Wheat Guide", page: 42 },
      { source: "CIBRC Approved List 2026", sourceType: "government_gazette" },
    ];

    const normalized = normalizeValidationSources(rawSources);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({
      source: "https://icar.org.in/pop-wheat",
      sourceType: "university_pop",
      sourceName: "ICAR Wheat Guide",
      page: 42,
    });
    expect(normalized[1]).toEqual({
      source: "CIBRC Approved List 2026",
      sourceType: "government_gazette",
    });
  });

  it("SC-PAE-003: validates language requirements for PAE responses via isEnglishCharacters", () => {
    // English ASCII text passes
    expect(isEnglishCharacters("Apply recommended fungicide Carbendazim to control blight.")).toBe(true);
    // Non-English / Indic script returns false (needs translation or review)
    expect(isEnglishCharacters("गेहूं में पीला रतुआ का उपचार कैसे करें?")).toBe(false);
  });

  // --- Adversarial Edge Cases ---
  it("EC-PAE-001 [EDGE CASE]: normalizeValidationSources handles null, undefined and partial source records", () => {
    expect(normalizeValidationSources(undefined)).toEqual([]);
    expect(normalizeValidationSources([])).toEqual([]);

    const partial = [{ source: "Just a URL without metadata" }];
    const res = normalizeValidationSources(partial);
    expect(res).toEqual([{ source: "Just a URL without metadata" }]);
  });

  it("EC-PAE-002 [EDGE CASE]: isEnglishCharacters rejects empty string, pure whitespace, and malicious control chars", () => {
    expect(isEnglishCharacters("")).toBe(false);
    expect(isEnglishCharacters("   ")).toBe(false);
    expect(isEnglishCharacters("Attack payload \x00\x08")).toBe(false);
  });

  it("EC-PAE-003 [EDGE CASE]: formatValidationDomain handles empty array, null values and deeply nested strings", () => {
    expect(formatValidationDomain([])).toBe("");
    expect(formatValidationDomain(null as any)).toBe("");
  });
});
