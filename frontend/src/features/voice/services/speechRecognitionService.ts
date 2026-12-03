import {
  getSpeechRecognitionCtor,
  type SpeechRecognitionCtor,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from "./speechSupport";

/**
 * Push-to-talk speech recognition as a small framework-agnostic state machine.
 *
 *   idle ──start()──▶ listening ──stop()──▶ processing ──▶ idle   (transcript delivered)
 *                        │                       └────────▶ error  (nothing usable heard)
 *                        └──cancel()──▶ idle   (transcript discarded)
 *
 * `unsupported` is terminal: the browser has no SpeechRecognition engine.
 *
 * The service never touches React. `useSpeechRecognition` wraps it with
 * `useSyncExternalStore`; presentational components only see state.
 */

export type RecognitionState =
  | "idle"
  | "listening"
  | "processing"
  | "error"
  | "unsupported";

export type RecognitionErrorCode =
  | "permission-denied"
  | "no-speech"
  | "network"
  | "no-microphone"
  | "language-not-supported"
  | "start-failed"
  | "unknown";

export const RECOGNITION_ERROR_MESSAGES: Record<RecognitionErrorCode, string> = {
  "permission-denied":
    "Microphone access was blocked. Allow it in your browser settings, or type instead.",
  "no-speech": "We didn't hear anything. Try again, or type instead.",
  network: "Speech recognition lost its connection. Try again, or type instead.",
  "no-microphone": "No microphone was found. You can type instead.",
  "language-not-supported":
    "Voice input isn't available for this language. You can type instead.",
  "start-failed": "Couldn't start voice input. Try again, or type instead.",
  unknown: "Voice input failed. Try again, or type instead.",
};

/** Maps a Web Speech error string to our codes. `aborted` is ours (cancel) and is ignored. */
export function mapRecognitionError(code: string): RecognitionErrorCode | null {
  switch (code) {
    case "aborted":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "permission-denied";
    case "no-speech":
      return "no-speech";
    case "network":
      return "network";
    case "audio-capture":
      return "no-microphone";
    case "language-not-supported":
      return "language-not-supported";
    default:
      return "unknown";
  }
}

export interface RecognitionSnapshot {
  state: RecognitionState;
  /** Live, not-yet-final text while listening. Display only - never submit it. */
  interimTranscript: string;
  error: RecognitionErrorCode | null;
}

export interface RecognitionStartOptions {
  lang: string;
  /** Called once, with the final trimmed transcript, after stop(). Never called on cancel. */
  onTranscript: (text: string) => void;
}

export interface RecognitionServiceOptions {
  /** Override the engine constructor (tests). `null` simulates an unsupported browser. */
  ctor?: SpeechRecognitionCtor | null;
  /** How long to wait for `onend` after stop() before finishing anyway. */
  stopTimeoutMs?: number;
}

const DEFAULT_STOP_TIMEOUT_MS = 3000;

function joinWords(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

export class SpeechRecognitionService {
  private readonly ctor: SpeechRecognitionCtor | null;
  private readonly stopTimeoutMs: number;
  private readonly listeners = new Set<() => void>();

  private snapshot: RecognitionSnapshot;
  private recognition: SpeechRecognitionLike | null = null;
  private onTranscript: ((text: string) => void) | null = null;
  private finalText = "";
  private lastInterim = "";
  private pendingError: RecognitionErrorCode | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RecognitionServiceOptions = {}) {
    this.ctor = "ctor" in options ? (options.ctor ?? null) : getSpeechRecognitionCtor();
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.snapshot = {
      state: this.ctor ? "idle" : "unsupported",
      interimTranscript: "",
      error: null,
    };
  }

  // Arrow properties so they can be passed straight to useSyncExternalStore.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): RecognitionSnapshot => this.snapshot;

  get isSupported(): boolean {
    return this.ctor !== null;
  }

  start({ lang, onTranscript }: RecognitionStartOptions): void {
    if (!this.ctor) return; // state is already "unsupported"
    if (this.recognition) return; // already listening / processing

    this.finalText = "";
    this.lastInterim = "";
    this.pendingError = null;

    let rec: SpeechRecognitionLike;
    try {
      rec = new this.ctor();
    } catch {
      this.set({ state: "error", interimTranscript: "", error: "start-failed" });
      return;
    }

    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    // Every handler ignores events from a recognition that is no longer current
    // (cancelled, or replaced), so late events can never corrupt a newer session.
    rec.onresult = (event) => {
      if (this.recognition === rec) this.handleResult(event);
    };
    rec.onerror = (event) => {
      if (this.recognition !== rec) return;
      const mapped = mapRecognitionError(event.error);
      if (mapped) this.pendingError = mapped;
    };
    rec.onend = () => {
      if (this.recognition === rec) this.finish();
    };

    this.recognition = rec;
    this.onTranscript = onTranscript;
    this.set({ state: "listening", interimTranscript: "", error: null });

    try {
      rec.start();
    } catch {
      this.teardown();
      this.set({ state: "error", interimTranscript: "", error: "start-failed" });
    }
  }

  /** Stop listening and deliver what was heard ("send"). */
  stop(): void {
    const rec = this.recognition;
    if (!rec || this.snapshot.state !== "listening") return;

    this.set({ state: "processing" });
    // Some engines never fire `end` after stop(); don't leave the UI spinning.
    this.stopTimer = setTimeout(() => {
      if (this.recognition === rec) this.finish();
    }, this.stopTimeoutMs);

    try {
      rec.stop();
    } catch {
      this.finish();
    }
  }

  /** Abort and discard everything heard. Releases the microphone immediately. */
  cancel(): void {
    const rec = this.recognition;
    if (!rec) {
      this.clearError();
      return;
    }
    // Detach first so the abort-triggered `error`/`end` events are ignored.
    this.teardown();
    try {
      rec.abort();
    } catch {
      /* already stopped */
    }
    this.set({ state: "idle", interimTranscript: "", error: null });
  }

  clearError(): void {
    if (this.snapshot.state === "error") {
      this.set({ state: "idle", interimTranscript: "", error: null });
    }
  }

  /** Cancel and drop all subscribers. Safe to call more than once. */
  dispose(): void {
    this.cancel();
    this.listeners.clear();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private handleResult(event: SpeechRecognitionEventLike): void {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result?.[0]?.transcript ?? "";
      if (result?.isFinal) {
        this.finalText = joinWords(this.finalText, text);
      } else {
        interim = joinWords(interim, text);
      }
    }
    this.lastInterim = interim;
    if (this.snapshot.state === "listening") {
      this.set({ interimTranscript: interim });
    }
  }

  private finish(): void {
    // Some engines leave the last words as interim; use them rather than lose them.
    const text = (this.finalText || this.lastInterim).trim();
    const error = this.pendingError;
    const deliver = this.onTranscript;
    this.teardown();

    if (text) {
      // A partial transcript beats an error: the user can review/edit it.
      this.set({ state: "idle", interimTranscript: "", error: null });
      deliver?.(text);
      return;
    }
    this.set({ state: "error", interimTranscript: "", error: error ?? "no-speech" });
  }

  private teardown(): void {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    const rec = this.recognition;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
    }
    this.recognition = null;
    this.onTranscript = null;
    this.finalText = "";
    this.lastInterim = "";
    this.pendingError = null;
  }

  private set(patch: Partial<RecognitionSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (
      next.state === this.snapshot.state &&
      next.interimTranscript === this.snapshot.interimTranscript &&
      next.error === this.snapshot.error
    ) {
      return;
    }
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}
