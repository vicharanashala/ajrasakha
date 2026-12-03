import {
  createBrowserUtterance,
  getSpeechSynthesis,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
  type SpeechVoiceLike,
} from "./speechSupport";

/**
 * Text-to-speech playback with a hard "one stream at a time" guarantee.
 *
 * A single controller owns the (global) browser speech queue. Every response
 * plays under an `id`; starting playback for a new id cancels whatever was
 * playing, and all callbacks from a superseded session are ignored via a
 * session token, so stale `end`/`error` events can never flip the UI state.
 *
 *   idle ─play()─▶ loading ─▶ playing ⇄ paused ─▶ idle
 *                     └────────────────────────────▶ error (voice-unavailable | engine-error | empty-text)
 */

export type PlaybackState =
  | "idle"
  | "loading"
  | "playing"
  | "paused"
  | "error"
  | "unsupported";

export type PlaybackErrorCode =
  | "voice-unavailable"
  | "engine-error"
  | "empty-text";

export const PLAYBACK_ERROR_MESSAGES: Record<PlaybackErrorCode, string> = {
  "voice-unavailable":
    "No voice is installed for this language on your device. The text is still readable.",
  "engine-error": "Audio playback failed. The text is still readable.",
  "empty-text": "There is nothing to read aloud.",
};

export interface PlaybackSnapshot {
  supported: boolean;
  /** Id of the response that currently owns the audio, if any. */
  activeId: string | null;
  state: PlaybackState;
  error: { id: string; code: PlaybackErrorCode } | null;
}

/** What a single response should render, derived from the shared snapshot. */
export function selectPlayback(
  snapshot: PlaybackSnapshot,
  id: string
): { supported: boolean; state: PlaybackState; error: PlaybackErrorCode | null } {
  if (!snapshot.supported) {
    return { supported: false, state: "unsupported", error: null };
  }
  const mine = snapshot.activeId === id;
  return {
    supported: true,
    state: mine ? snapshot.state : "idle",
    error: mine && snapshot.error?.id === id ? snapshot.error.code : null,
  };
}

// ── text preparation ─────────────────────────────────────────────────────────

/** Strips markdown/URLs so the engine doesn't read out symbols. */
export function prepareSpeechText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_`#>~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function breakLongSentence(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const pieces: string[] = [];
  let current = "";
  for (const word of sentence.split(" ")) {
    if (current && current.length + 1 + word.length > max) {
      pieces.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Splits text into sentence-aligned chunks. Chrome silently stops long
 * utterances after ~15s, so we speak a queue of short ones instead.
 * Sentence ends include the Devanagari danda (। ॥).
 */
export function splitIntoChunks(text: string, maxChars = 180): string[] {
  const sentences = text.split(/(?<=[.!?।॥])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    for (const piece of breakLongSentence(sentence, maxChars)) {
      if (current && current.length + 1 + piece.length > maxChars) {
        chunks.push(current);
        current = piece;
      } else {
        current = current ? `${current} ${piece}` : piece;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// ── voice selection ──────────────────────────────────────────────────────────

const norm = (tag: string) => tag.toLowerCase().replace(/_/g, "-");

/** Exact locale match first, then any voice sharing the base language (e.g. `hi`). */
export function pickVoice(
  voices: readonly SpeechVoiceLike[],
  lang: string
): SpeechVoiceLike | null {
  const wanted = norm(lang);
  const base = wanted.split("-")[0];
  return (
    voices.find((v) => norm(v.lang) === wanted) ??
    voices.find((v) => norm(v.lang).split("-")[0] === base) ??
    null
  );
}

// ── controller ───────────────────────────────────────────────────────────────

export interface PlaybackOptions {
  /** Override the engine (tests). `null` simulates an unsupported browser. */
  synth?: SpeechSynthesisLike | null;
  createUtterance?: (text: string) => SpeechUtteranceLike;
  /** Voices load asynchronously; how long to wait for them before deciding. */
  voiceWaitMs?: number;
  maxChunkChars?: number;
}

export class SpeechPlaybackController {
  private readonly synth: SpeechSynthesisLike | null;
  private readonly createUtterance: (text: string) => SpeechUtteranceLike;
  private readonly voiceWaitMs: number;
  private readonly maxChunkChars: number;
  private readonly listeners = new Set<() => void>();

  private snapshot: PlaybackSnapshot;
  private token = 0;
  /** Held so the browser can't garbage-collect an utterance mid-speech (Chrome bug: `end` never fires). */
  private currentUtterance: SpeechUtteranceLike | null = null;

  constructor(options: PlaybackOptions = {}) {
    this.synth = "synth" in options ? (options.synth ?? null) : getSpeechSynthesis();
    this.createUtterance = options.createUtterance ?? createBrowserUtterance;
    this.voiceWaitMs = options.voiceWaitMs ?? 1500;
    this.maxChunkChars = options.maxChunkChars ?? 180;
    this.snapshot = {
      supported: this.synth !== null,
      activeId: null,
      state: this.synth ? "idle" : "unsupported",
      error: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): PlaybackSnapshot => this.snapshot;

  /** True while an utterance is retained for the engine; false once stopped/finished. */
  get hasActiveUtterance(): boolean {
    return this.currentUtterance !== null;
  }

  /** Speak `rawText` for response `id`, stopping any other playback first. */
  async play(id: string, rawText: string, lang: string): Promise<void> {
    const synth = this.synth;
    if (!synth) return;

    const token = this.beginSession();
    const text = prepareSpeechText(rawText);
    if (!text) {
      this.set({
        activeId: id,
        state: "error",
        error: { id, code: "empty-text" },
      });
      return;
    }

    this.set({ activeId: id, state: "loading", error: null });

    const { voice, voicesKnown } = await this.resolveVoice(lang);
    if (token !== this.token) return; // superseded while voices were loading

    // Voices are listed but none speaks this language: reading the text with
    // the wrong voice would be unintelligible, so report it instead.
    if (voicesKnown && !voice) {
      this.set({
        activeId: id,
        state: "error",
        error: { id, code: "voice-unavailable" },
      });
      return;
    }

    const chunks = splitIntoChunks(text, this.maxChunkChars);
    const speakAt = (index: number): void => {
      if (token !== this.token) return;
      if (index >= chunks.length) {
        this.currentUtterance = null;
        this.set({ activeId: null, state: "idle", error: null });
        return;
      }

      const utterance = this.createUtterance(chunks[index]);
      utterance.lang = voice?.lang ?? lang;
      if (voice) utterance.voice = voice;
      utterance.onstart = () => {
        if (token === this.token && this.snapshot.state === "loading") {
          this.set({ state: "playing" });
        }
      };
      utterance.onend = () => speakAt(index + 1);
      utterance.onerror = (event) => {
        if (token !== this.token) return;
        // `cancel()` surfaces as interrupted/canceled; that is us, not a failure.
        if (event?.error === "interrupted" || event?.error === "canceled") return;
        this.beginSession(); // invalidate the rest of this queue
        this.set({
          activeId: id,
          state: "error",
          error: { id, code: "engine-error" },
        });
      };

      this.currentUtterance = utterance;
      synth.speak(utterance);
    };
    speakAt(0);
  }

  pause(id: string): void {
    if (!this.synth || this.snapshot.activeId !== id || this.snapshot.state !== "playing") {
      return;
    }
    this.synth.pause();
    this.set({ state: "paused" });
  }

  resume(id: string): void {
    if (!this.synth || this.snapshot.activeId !== id || this.snapshot.state !== "paused") {
      return;
    }
    this.synth.resume();
    this.set({ state: "playing" });
  }

  /**
   * Stop playback. With an `id`, only if that response owns the audio (so one
   * response unmounting never silences another). Without, stops everything.
   */
  stop(id?: string): void {
    if (!this.synth) return;
    if (id !== undefined && this.snapshot.activeId !== id) return;
    this.beginSession();
    this.set({ activeId: null, state: "idle", error: null });
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Cancels the engine queue and invalidates every in-flight callback. */
  private beginSession(): number {
    this.token += 1;
    this.currentUtterance = null;
    try {
      this.synth?.cancel();
    } catch {
      /* engine already idle */
    }
    return this.token;
  }

  private async resolveVoice(
    lang: string
  ): Promise<{ voice: SpeechVoiceLike | null; voicesKnown: boolean }> {
    let voices = this.synth?.getVoices() ?? [];
    if (voices.length === 0) voices = await this.waitForVoices();
    return { voice: pickVoice(voices, lang), voicesKnown: voices.length > 0 };
  }

  private waitForVoices(): Promise<SpeechVoiceLike[]> {
    const synth = this.synth;
    if (!synth) return Promise.resolve([]);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        synth.removeEventListener?.("voiceschanged", finish);
        resolve(synth.getVoices());
      };
      timer = setTimeout(finish, this.voiceWaitMs);
      synth.addEventListener?.("voiceschanged", finish);
    });
  }

  private set(patch: Partial<PlaybackSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (
      next.supported === this.snapshot.supported &&
      next.activeId === this.snapshot.activeId &&
      next.state === this.snapshot.state &&
      next.error === this.snapshot.error
    ) {
      return;
    }
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}
