import { env } from "@/config/env";
import { apiFetch } from "@/hooks/api/api-fetch";
import { canShareScreen } from "./screen";
import type { BreakReason, CheckResult, ProctoringState, SetupResult } from "./types";

/**
 * Change this whenever the notice in CameraSetupDialog changes. Everyone is then asked to agree again,
 * and we know what each person agreed to.
 */
export const CONSENT_VERSION = "2027-01-live-check-incident-photos";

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
    postForState("/sessions", {
      ...setup,
      screen: canShareScreen() ? "shared" : "unsupported",
      consentVersion: CONSENT_VERSION,
    }),
  endSession: () => postForState("/sessions/end"),
  recordCheck: (result: CheckResult) => post<{ success: boolean }>("/checks", { result }),
  reportIncident: (photo?: string) => postForState("/incidents", { photo }),
  endIncident: () => postForState("/incidents/end"),
  startBreak: (minutes: number, reason: BreakReason) =>
    postForState("/breaks", { minutes, reason }),
  extendBreak: (minutes: number) => postForState("/breaks/extend", { minutes }),
  endBreak: () => postForState("/breaks/end"),
};
