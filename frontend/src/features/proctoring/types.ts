export type CameraStatus = "on";
/** Phones cannot share their screen. */
export type ScreenStatus = "shared" | "unsupported";
export type CheckResult = "one_face" | "no_face" | "multiple_faces" | "camera_off";
export type BreakReason = "tea" | "lunch" | "prayer" | "call" | "other";

export interface ProctoringState {
  enabled: boolean;
  serverTime: string;
  checkIntervalSeconds: { min: number; max: number };
  session: { id: string; camera: CameraStatus; consentVersion: string; startedAt: string } | null;
  /** Checks in a row, up to now, that found nobody. */
  missedChecks: number;
  missedChecksForIncident: number;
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
