/**
 * Minimal structural types + feature detection for the Web Speech API.
 *
 * TypeScript's bundled DOM lib does not ship `SpeechRecognition` types, and
 * `SpeechSynthesis` differs slightly between browsers, so the services depend
 * on these small interfaces instead of browser globals. That also makes them
 * injectable with fakes in tests.
 */

// ── Speech recognition ───────────────────────────────────────────────────────

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    readonly length: number;
    readonly [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(
  scope: object = globalThis
): SpeechRecognitionCtor | null {
  const s = scope as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return s.SpeechRecognition ?? s.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(scope: object = globalThis): boolean {
  return getSpeechRecognitionCtor(scope) !== null;
}

// ── Speech synthesis ─────────────────────────────────────────────────────────

export interface SpeechVoiceLike {
  lang: string;
  name: string;
  default?: boolean;
  localService?: boolean;
}

export interface SpeechUtteranceLike {
  text: string;
  lang: string;
  voice: SpeechVoiceLike | null;
  rate: number;
  pitch: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

export interface SpeechSynthesisLike {
  speak(utterance: SpeechUtteranceLike): void;
  cancel(): void;
  pause(): void;
  resume(): void;
  getVoices(): SpeechVoiceLike[];
  addEventListener?(type: "voiceschanged", listener: () => void): void;
  removeEventListener?(type: "voiceschanged", listener: () => void): void;
}

export function getSpeechSynthesis(
  scope: object = globalThis
): SpeechSynthesisLike | null {
  const s = scope as { speechSynthesis?: SpeechSynthesisLike };
  return s.speechSynthesis ?? null;
}

/** Default utterance factory; the services accept an override for tests. */
export function createBrowserUtterance(text: string): SpeechUtteranceLike {
  return new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike;
}

export function isSpeechSynthesisSupported(scope: object = globalThis): boolean {
  return (
    getSpeechSynthesis(scope) !== null &&
    typeof (scope as { SpeechSynthesisUtterance?: unknown })
      .SpeechSynthesisUtterance === "function"
  );
}
