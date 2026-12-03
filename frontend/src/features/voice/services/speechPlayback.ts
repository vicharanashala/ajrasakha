import { SpeechPlaybackController } from "./speechSynthesisService";

/**
 * App-wide playback controller. It must be a singleton because the browser has
 * exactly one speech queue - that is what makes "only one response plays at a
 * time" hold across every component that offers a Listen button.
 */
let instance: SpeechPlaybackController | null = null;
let pagehideBound = false;

export function getSpeechPlayback(): SpeechPlaybackController {
  if (!instance) {
    instance = new SpeechPlaybackController();
  }
  if (!pagehideBound && typeof window !== "undefined") {
    pagehideBound = true;
    // Browsers can keep speaking across a reload/navigation; stop explicitly.
    window.addEventListener("pagehide", () => instance?.stop());
  }
  return instance;
}

/**
 * Stop any response audio. Call when a new prompt is submitted or a new voice
 * capture starts. No-op if playback was never used.
 */
export function stopAllSpeech(): void {
  instance?.stop();
}

/** Test seam: swap in a controller built around a fake engine (or `null` to reset). */
export function setSpeechPlaybackForTesting(
  controller: SpeechPlaybackController | null
): void {
  instance?.stop();
  instance = controller;
}
