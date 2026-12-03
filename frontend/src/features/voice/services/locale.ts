/**
 * Locale helpers shared by speech recognition (STT) and speech synthesis (TTS).
 *
 * Pure functions only - no browser globals are read here (callers pass
 * `navigator.languages` in), so everything is trivially unit-testable.
 */

export const DEFAULT_SPEECH_LOCALE = "en-IN";

/** Unicode script -> most likely locale. Devanagari maps to Hindi (Marathi etc. share the script). */
const SCRIPT_LOCALES: ReadonlyArray<{ locale: string; pattern: RegExp }> = [
  { locale: "hi-IN", pattern: /[ऀ-ॿ]/g },
  { locale: "bn-IN", pattern: /[ঀ-৿]/g },
  { locale: "pa-IN", pattern: /[਀-੿]/g },
  { locale: "gu-IN", pattern: /[઀-૿]/g },
  { locale: "or-IN", pattern: /[଀-୿]/g },
  { locale: "ta-IN", pattern: /[஀-௿]/g },
  { locale: "te-IN", pattern: /[ఀ-౿]/g },
  { locale: "kn-IN", pattern: /[ಀ-೿]/g },
  { locale: "ml-IN", pattern: /[ഀ-ൿ]/g },
  { locale: "ur-IN", pattern: /[؀-ۿ]/g },
];

/** Normalises a BCP-47-ish tag. Returns null for empty / "auto" / non-string input. */
export function normalizeLocale(tag: string | null | undefined): string | null {
  if (typeof tag !== "string") return null;
  const cleaned = tag.trim().replace(/_/g, "-");
  if (!cleaned || cleaned.toLowerCase() === "auto") return null;
  return cleaned;
}

/** Returns the locale of the dominant non-Latin script in `text`, or null when there is none. */
export function detectLocaleFromText(text: string): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const { locale, pattern } of SCRIPT_LOCALES) {
    const count = text.match(pattern)?.length ?? 0;
    if (count > bestCount) {
      best = locale;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Locale to listen in: explicit choice -> first browser language -> fallback.
 */
export function resolveRecognitionLocale(
  preferred: string | null | undefined,
  navigatorLanguages: readonly string[] = [],
  fallback: string = DEFAULT_SPEECH_LOCALE
): string {
  return (
    normalizeLocale(preferred) ??
    normalizeLocale(navigatorLanguages[0]) ??
    normalizeLocale(fallback) ??
    DEFAULT_SPEECH_LOCALE
  );
}

/**
 * Locale to speak in: explicit choice -> script of the text itself -> an
 * English browser language (Latin text) -> fallback.
 *
 * The text is inspected because reading Hindi/Telugu text with an English
 * voice is unintelligible, and this app routinely shows regional-language
 * answers regardless of the browser UI language.
 */
export function resolveSynthesisLocale(
  preferred: string | null | undefined,
  text: string,
  navigatorLanguages: readonly string[] = [],
  fallback: string = DEFAULT_SPEECH_LOCALE
): string {
  const explicit = normalizeLocale(preferred);
  if (explicit) return explicit;

  const fromScript = detectLocaleFromText(text);
  if (fromScript) return fromScript;

  const english = navigatorLanguages
    .map(normalizeLocale)
    .find((l): l is string => !!l && l.toLowerCase().startsWith("en"));
  return english ?? normalizeLocale(fallback) ?? DEFAULT_SPEECH_LOCALE;
}

/** Reads `navigator.languages` defensively (SSR / tests / old browsers). */
export function getNavigatorLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}
