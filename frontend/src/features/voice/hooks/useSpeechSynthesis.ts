import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  getNavigatorLanguages,
  resolveSynthesisLocale,
} from "../services/locale";
import { getSpeechPlayback } from "../services/speechPlayback";
import {
  selectPlayback,
  type PlaybackErrorCode,
  type PlaybackState,
} from "../services/speechSynthesisService";

export interface UseSpeechSynthesisResult {
  supported: boolean;
  state: PlaybackState;
  error: PlaybackErrorCode | null;
  /** Speak `text`. `lang` overrides the locale inferred from the text/browser. */
  play: (text: string, lang?: string) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

/**
 * Per-response view of the shared playback controller. `id` must be unique per
 * response; because the controller is a singleton, playing one id stops every
 * other. The response's audio is stopped when its component unmounts.
 */
export function useSpeechSynthesis(
  id: string,
  defaultLocale?: string
): UseSpeechSynthesisResult {
  const controller = getSpeechPlayback();
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const view = selectPlayback(snapshot, id);

  // Unmount (route/view change, list re-render) or id change: release the audio
  // if - and only if - this response owns it.
  useEffect(() => () => controller.stop(id), [controller, id]);

  const play = useCallback(
    (text: string, lang?: string) => {
      void controller.play(
        id,
        text,
        resolveSynthesisLocale(lang, text, getNavigatorLanguages(), defaultLocale)
      );
    },
    [controller, id, defaultLocale]
  );
  const pause = useCallback(() => controller.pause(id), [controller, id]);
  const resume = useCallback(() => controller.resume(id), [controller, id]);
  const stop = useCallback(() => controller.stop(id), [controller, id]);

  return { ...view, play, pause, resume, stop };
}
