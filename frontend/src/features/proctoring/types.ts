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
  /** How long nobody may be in view before each step. */
  absenceSeconds: { warning: number; urgent: number; incident: number };
  incidentPhotoIntervalSeconds: number;
  /** When the incident that is still going on started. */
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
