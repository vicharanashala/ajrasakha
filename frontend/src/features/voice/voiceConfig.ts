import { env } from "@/config/env";

/**
 * Feature flags for the voice layer. Read lazily (functions, not constants) so
 * runtime-injected Docker config is honoured, matching `config/env.ts`.
 */
export const voiceConfig = {
  inputEnabled: (): boolean => env.voice.inputEnabled(),
  ttsEnabled: (): boolean => env.voice.ttsEnabled(),
  defaultLocale: (): string => env.voice.defaultLocale(),
};
