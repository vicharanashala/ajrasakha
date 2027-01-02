export type CameraStatus = "on";
/** Phones cannot share their screen. */
export type ScreenStatus = "shared" | "unsupported";
export type BreakReason = "tea" | "lunch" | "prayer" | "call" | "other";

export interface ProctoringState {
  enabled: boolean;
  serverTime: string;
  session: { id: string; camera: CameraStatus; consentVersion: string; startedAt: string } | null;
  /** How long nobody may be in view before each step. */
  absenceSeconds: { warning: number; urgent: number; incident: number };
  incidentConfirmSeconds: number;
  /** When the person left, if an incident is still going on. */
  incidentSince: string | null;
  activeBreak: {
    id: string;
    reason: BreakReason;
    startedAt: string;
    plannedEndAt: string;
  } | null;
  breakMinutesUsedToday: number;
  breakDailyLimitMinutes: number;
  maxBreakMinutes: number;
  /** Server clock minus this device's clock, added by the browser when the state arrives. */
  clockOffsetMs: number;
}

export interface SetupResult {
  camera: CameraStatus;
}
