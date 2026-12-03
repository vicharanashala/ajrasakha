/**
 * In-memory stand-ins for the browser speech engines, used only by tests.
 * Deliberately free of any test-runner import so `tsc` can still type-check it.
 */
import type {
  SpeechRecognitionLike,
  SpeechSynthesisLike,
  SpeechUtteranceLike,
  SpeechVoiceLike,
} from "./speechSupport";

// ── recognition ──────────────────────────────────────────────────────────────

export class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  static startShouldThrow = false;

  static reset(): void {
    FakeRecognition.instances = [];
    FakeRecognition.startShouldThrow = false;
  }
  static get last(): FakeRecognition {
    return FakeRecognition.instances[FakeRecognition.instances.length - 1];
  }

  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: (() => void) | null = null;

  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start(): void {
    if (FakeRecognition.startShouldThrow) throw new Error("InvalidStateError");
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
  abort(): void {
    this.aborted = true;
  }

  /** Simulate the engine emitting recognition results. */
  emitResult(parts: Array<{ text: string; isFinal: boolean }>, resultIndex = 0): void {
    const results = parts.map((p) =>
      Object.assign([{ transcript: p.text }], { isFinal: p.isFinal })
    );
    this.onresult?.({ resultIndex, results });
  }
  emitError(error: string): void {
    this.onerror?.({ error });
  }
  emitEnd(): void {
    this.onend?.();
  }
}

// ── synthesis ────────────────────────────────────────────────────────────────

export class FakeUtterance implements SpeechUtteranceLike {
  lang = "";
  voice: SpeechVoiceLike | null = null;
  rate = 1;
  pitch = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  constructor(public text: string) {}
}

export class FakeSynth implements SpeechSynthesisLike {
  /** Every utterance ever passed to speak(), in order. */
  spoken: FakeUtterance[] = [];
  /** The utterance the "engine" is currently speaking. */
  active: FakeUtterance | null = null;
  cancelCount = 0;
  pauseCount = 0;
  resumeCount = 0;
  private voicesChangedListeners = new Set<() => void>();

  constructor(public voices: SpeechVoiceLike[] = []) {}

  speak(utterance: SpeechUtteranceLike): void {
    const u = utterance as FakeUtterance;
    this.spoken.push(u);
    this.active = u;
  }
  /** Like Chrome: cancelling surfaces an `interrupted` error on the active utterance. */
  cancel(): void {
    this.cancelCount += 1;
    const u = this.active;
    this.active = null;
    u?.onerror?.({ error: "interrupted" });
  }
  pause(): void {
    this.pauseCount += 1;
  }
  resume(): void {
    this.resumeCount += 1;
  }
  getVoices(): SpeechVoiceLike[] {
    return this.voices;
  }
  addEventListener(_type: "voiceschanged", listener: () => void): void {
    this.voicesChangedListeners.add(listener);
  }
  removeEventListener(_type: "voiceschanged", listener: () => void): void {
    this.voicesChangedListeners.delete(listener);
  }

  // test helpers
  emitVoicesChanged(voices: SpeechVoiceLike[]): void {
    this.voices = voices;
    [...this.voicesChangedListeners].forEach((l) => l());
  }
  startActive(): void {
    this.active?.onstart?.();
  }
  endActive(): void {
    const u = this.active;
    this.active = null;
    u?.onend?.();
  }
  failActive(error: string): void {
    this.active?.onerror?.({ error });
  }
}

export const createFakeUtterance = (text: string): SpeechUtteranceLike =>
  new FakeUtterance(text);
