import { env } from "@/config/env";
import { apiFetch } from "@/hooks/api/api-fetch";
import type { BreakReason, CheckResult, ProctoringState, SetupResult } from "./types";

/** Change this whenever the notice in CameraSetupDialog changes, so we know what each person agreed to. */
const CONSENT_VERSION = "2027-01-camera-required-on-device";

const BASE_URL = `${env.apiBaseUrl()}/proctoring`;

const post = <T>(path: string, body: object = {}) =>
  apiFetch<T>(`${BASE_URL}${path}`, { method: "POST", body: JSON.stringify(body) });

const withClockOffset = (
  state: Omit<ProctoringState, "clockOffsetMs"> | null,
): ProctoringState | null =>
  state && {
    ...state,
    clockOffsetMs: new Date(state.serverTime).getTime() - Date.now(),
  };

const postForState = async (path: string, body?: object) =>
  withClockOffset(await post<ProctoringState>(path, body));

export const proctoringApi = {
  getState: async () => withClockOffset(await apiFetch<ProctoringState>(`${BASE_URL}/me`)),
  startSession: (setup: SetupResult) =>
    postForState("/sessions", { ...setup, consentVersion: CONSENT_VERSION }),
  endSession: () => postForState("/sessions/end"),
  recordCheck: (result: CheckResult) =>
    post<{ promptPresence: boolean }>("/checks", { result }),
  startBreak: (minutes: number, reason: BreakReason) =>
    postForState("/breaks", { minutes, reason }),
  extendBreak: (minutes: number) => postForState("/breaks/extend", { minutes }),
  endBreak: () => postForState("/breaks/end"),
};
