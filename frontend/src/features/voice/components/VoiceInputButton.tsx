import { Loader2, Mic, MicOff, Square, X } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { cn } from "@/lib/utils";
import { useSpeechRecognition } from "../hooks/useSpeechRecognition";
import { stopAllSpeech } from "../services/speechPlayback";
import { RECOGNITION_ERROR_MESSAGES } from "../services/speechRecognitionService";
import { voiceConfig } from "../voiceConfig";

export interface VoiceInputButtonProps {
  /** Receives the final transcript. Append it to the field so the user can review/edit before submitting. */
  onTranscript: (text: string) => void;
  /** Explicit locale such as "hi-IN". Omit to follow the browser language. */
  lang?: string;
  disabled?: boolean;
  className?: string;
}

const UNSUPPORTED_MESSAGE =
  "Voice input isn't supported in this browser. You can still type.";

/**
 * Push-to-talk control: Start -> (Done | Cancel). Purely presentational; all
 * speech logic lives in useSpeechRecognition / SpeechRecognitionService. It
 * never blocks the text input - every failure degrades to a short message.
 */
export function VoiceInputButton({
  onTranscript,
  lang,
  disabled,
  className,
}: VoiceInputButtonProps) {
  const { state, interimTranscript, error, isSupported, start, stop, cancel } =
    useSpeechRecognition({
      lang,
      defaultLocale: voiceConfig.defaultLocale(),
      onTranscript,
    });

  if (!voiceConfig.inputEnabled()) return null;

  const handleStart = () => {
    // A new capture must not compete with (or record) response audio.
    stopAllSpeech();
    start();
  };

  const statusText =
    state === "listening"
      ? "Listening… speak now"
      : state === "processing"
        ? "Processing speech…"
        : state === "error" && error
          ? RECOGNITION_ERROR_MESSAGES[error]
          : state === "unsupported"
            ? UNSUPPORTED_MESSAGE
            : "";

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {state === "listening" ? (
        <>
          <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
          </span>
          <Button
            type="button"
            size="sm"
            onClick={stop}
            aria-label="Stop recording and use what you said"
          >
            <Square aria-hidden="true" />
            Done
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={cancel}
            aria-label="Cancel voice input and discard what you said"
          >
            <X aria-hidden="true" />
            Cancel
          </Button>
        </>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleStart}
          disabled={disabled || !isSupported || state === "processing"}
          aria-label={
            !isSupported
              ? "Voice input is not supported in this browser"
              : state === "processing"
                ? "Processing speech"
                : "Start voice input"
          }
          title={!isSupported ? UNSUPPORTED_MESSAGE : "Speak your question"}
        >
          {state === "processing" ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : isSupported ? (
            <Mic aria-hidden="true" />
          ) : (
            <MicOff aria-hidden="true" />
          )}
          Voice
        </Button>
      )}

      {/* Live interim text is visual only: announcing every partial word would flood screen readers. */}
      {state === "listening" && interimTranscript && (
        <span
          className="max-w-[16rem] truncate text-xs italic text-muted-foreground"
          aria-hidden="true"
        >
          {interimTranscript}
        </span>
      )}

      {/* Status changes (listening / processing / error) are announced politely. */}
      <span
        role="status"
        aria-live="polite"
        className={cn(
          "text-xs",
          state === "error"
            ? "text-red-600 dark:text-red-400"
            : "text-muted-foreground",
          // Unsupported is conveyed by the disabled button + title; keep the sentence for assistive tech only.
          (state === "unsupported" || state === "idle") && "sr-only"
        )}
      >
        {statusText}
      </span>
    </div>
  );
}
