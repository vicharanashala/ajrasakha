import { Loader2, Pause, Play, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { cn } from "@/lib/utils";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import { PLAYBACK_ERROR_MESSAGES } from "../services/speechSynthesisService";
import { voiceConfig } from "../voiceConfig";

export interface TtsControlsProps {
  /** Unique per response. Playing one id stops any other. */
  id: string;
  /** The response text to read aloud. */
  text: string;
  /** Explicit locale such as "te-IN". Omit to infer from the text's script / browser language. */
  lang?: string;
  className?: string;
}

const STATE_ANNOUNCEMENTS = {
  loading: "Preparing audio",
  playing: "Playing audio",
  paused: "Audio paused",
} as const;

/**
 * Per-response Listen / Pause / Resume / Stop controls.
 *
 * If the browser has no speech engine, or TTS is switched off by config, this
 * renders nothing so the text stays the only (fully readable) interface. A
 * missing voice pack shows a short, non-blocking notice instead.
 */
export function TtsControls({ id, text, lang, className }: TtsControlsProps) {
  const { supported, state, error, play, pause, resume, stop } =
    useSpeechSynthesis(id, voiceConfig.defaultLocale());

  if (!voiceConfig.ttsEnabled() || !supported || !text.trim()) return null;

  const announcement =
    state === "loading" || state === "playing" || state === "paused"
      ? STATE_ANNOUNCEMENTS[state]
      : error
        ? PLAYBACK_ERROR_MESSAGES[error]
        : "";

  return (
    <div
      className={cn("flex flex-wrap items-center gap-2", className)}
      role="group"
      aria-label="Read this response aloud"
    >
      {(state === "idle" || state === "error") && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => play(text, lang)}
          aria-label="Listen to this response"
        >
          <Volume2 aria-hidden="true" />
          Listen
        </Button>
      )}

      {state === "loading" && (
        <Button type="button" size="sm" variant="ghost" disabled aria-label="Preparing audio">
          <Loader2 className="animate-spin" aria-hidden="true" />
          Preparing…
        </Button>
      )}

      {state === "playing" && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={pause}
          aria-label="Pause audio"
        >
          <Pause aria-hidden="true" />
          Pause
        </Button>
      )}

      {state === "paused" && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={resume}
          aria-label="Resume audio"
        >
          <Play aria-hidden="true" />
          Resume
        </Button>
      )}

      {(state === "loading" || state === "playing" || state === "paused") && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={stop}
          aria-label="Stop audio"
        >
          <Square aria-hidden="true" />
          Stop
        </Button>
      )}

      <span
        role="status"
        aria-live="polite"
        className={cn(
          "text-xs",
          error ? "text-amber-700 dark:text-amber-400" : "sr-only"
        )}
      >
        {announcement}
      </span>
    </div>
  );
}
