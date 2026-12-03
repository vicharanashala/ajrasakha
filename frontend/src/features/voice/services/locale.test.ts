import { describe, expect, it } from "vitest";
import {
  detectLocaleFromText,
  normalizeLocale,
  resolveRecognitionLocale,
  resolveSynthesisLocale,
} from "./locale";

describe("normalizeLocale", () => {
  it("cleans tags and rejects empty / auto values", () => {
    expect(normalizeLocale("hi_IN")).toBe("hi-IN");
    expect(normalizeLocale("  te-IN ")).toBe("te-IN");
    expect(normalizeLocale("auto")).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });
});

describe("detectLocaleFromText", () => {
  it("detects regional scripts", () => {
    expect(detectLocaleFromText("नमस्ते किसान भाई")).toBe("hi-IN");
    expect(detectLocaleFromText("నమస్కారం రైతు")).toBe("te-IN");
    expect(detectLocaleFromText("வணக்கம் விவசாயி")).toBe("ta-IN");
  });

  it("returns null for Latin text", () => {
    expect(detectLocaleFromText("Apply neem oil every 7 days")).toBeNull();
  });

  it("picks the dominant script in mixed text", () => {
    expect(detectLocaleFromText("Use NPK खाद का प्रयोग करें और पानी दें")).toBe("hi-IN");
  });
});

describe("resolveRecognitionLocale", () => {
  it("prefers explicit, then browser, then fallback", () => {
    expect(resolveRecognitionLocale("hi-IN", ["en-US"], "en-IN")).toBe("hi-IN");
    expect(resolveRecognitionLocale(undefined, ["te-IN", "en"], "en-IN")).toBe("te-IN");
    expect(resolveRecognitionLocale("auto", [], "en-IN")).toBe("en-IN");
    expect(resolveRecognitionLocale(undefined, [])).toBe("en-IN");
  });
});

describe("resolveSynthesisLocale", () => {
  it("prefers explicit over everything", () => {
    expect(resolveSynthesisLocale("ta-IN", "नमस्ते", ["en-US"])).toBe("ta-IN");
  });

  it("follows the script of the text, not the browser language", () => {
    expect(resolveSynthesisLocale(undefined, "నమస్కారం", ["en-US"])).toBe("te-IN");
  });

  it("uses an English browser language for Latin text", () => {
    expect(resolveSynthesisLocale(undefined, "Water the crop", ["hi-IN", "en-GB"])).toBe("en-GB");
  });

  it("falls back when text is Latin and no English browser language exists", () => {
    expect(resolveSynthesisLocale(undefined, "Water the crop", ["hi-IN"], "en-IN")).toBe("en-IN");
  });
});
