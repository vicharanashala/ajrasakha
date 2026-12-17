import { resolveEnv } from "./runtime-env";

type EnvKey =
  | "VITE_ENABLE_MOCKS"
  | "VITE_API_BASE_URL"
  | "VITE_SARVAM_API_KEY"
  | "VITE_PLIVO_STREAM_URL"
  | "VITE_PLIVO_ENDPOINT_USERNAME"
  | "VITE_PLIVO_ENDPOINT_PASSWORD"
  | `VITE_PLIVO_${string}_USERNAME`
  | `VITE_PLIVO_${string}_PASSWORD`;

function getEnv(
  key: EnvKey,
  buildTimeValue: string | undefined,
  required = true,
  fallback = ""
): string {
  try {
    const value = resolveEnv(key, buildTimeValue);

    if (!value && required) {
      console.warn(`Missing environment variable: ${key}`);
    }

    return value || fallback;
  } catch (e) {
    return fallback;
  }
}

export const env = {
  apiBaseUrl: () =>
    getEnv("VITE_API_BASE_URL", import.meta.env.VITE_API_BASE_URL, true, "/api"),
  sarvamApiKey: () =>
    getEnv(
      "VITE_SARVAM_API_KEY",
      import.meta.env.VITE_SARVAM_API_KEY,
      true,
      "dummy-sarvam-api-key"
    ),
  plivo: {
    endpointUsername: () =>
      getEnv(
        "VITE_PLIVO_ENDPOINT_USERNAME",
        import.meta.env.VITE_PLIVO_ENDPOINT_USERNAME,
        false,
        "annamuser1293525305518427216"
      ),
    endpointPassword: () =>
      getEnv(
        "VITE_PLIVO_ENDPOINT_PASSWORD",
        import.meta.env.VITE_PLIVO_ENDPOINT_PASSWORD,
        false,
        "testing@annam26"
      ),
    streamUrl: () =>
      getEnv(
        "VITE_PLIVO_STREAM_URL",
        import.meta.env.VITE_PLIVO_STREAM_URL,
        false,
        "wss://dummy-stream-url.plivo.com"
      ),
  },
};
