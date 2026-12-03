import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  getNavigatorLanguages,
  resolveRecognitionLocale,
} from "../services/locale";
import {
  SpeechRecognitionService,
  type RecognitionErrorCode,
  type RecognitionState,
} from "../services/speechRecognitionService";

export interface UseSpeechRecognitionOptions {
  /** Explicit locale (e.g. "hi-IN"). Omit to follow the browser language. */
  lang?: string;
  /** Fallback when neither `lang` nor the browser language is usable. */
  defaultLocale?: string;
  /** Receives the final transcript after stop(). Not called on cancel. */
  onTranscript: (text: string) => void;
}

export interface UseSpeechRecognitionResult {
  state: RecognitionState;
  interimTranscript: string;
  error: RecognitionErrorCode | null;
  isSupported: boolean;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  clearError: () => void;
}

/**
 * React binding for SpeechRecognitionService. All browser/API logic lives in
 * the service; this hook only subscribes to it and guarantees the microphone
 * is released when the component unmounts.
 */
export function useSpeechRecognition({
  lang,
  defaultLocale,
  onTranscript,
}: UseSpeechRecognitionOptions): UseSpeechRecognitionResult {
  const [service] = useState(() => new SpeechRecognitionService());
  const snapshot = useSyncExternalStore(service.subscribe, service.getSnapshot);

  // Always call the latest callback without restarting a live session.
  const onTranscriptRef = useRef(onTranscript);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  // cancel() (not dispose()) so React StrictMode's mount/unmount/mount probe
  // leaves the service reusable.
  useEffect(() => () => service.cancel(), [service]);

  const start = useCallback(() => {
    service.start({
      lang: resolveRecognitionLocale(lang, getNavigatorLanguages(), defaultLocale),
      onTranscript: (text) => onTranscriptRef.current(text),
    });
  }, [service, lang, defaultLocale]);

  const stop = useCallback(() => service.stop(), [service]);
  const cancel = useCallback(() => service.cancel(), [service]);
  const clearError = useCallback(() => service.clearError(), [service]);

  return {
    state: snapshot.state,
    interimTranscript: snapshot.interimTranscript,
    error: snapshot.error,
    isSupported: service.isSupported,
    start,
    stop,
    cancel,
    clearError,
  };
}
