export type CameraStatus = "on" | "unavailable";
export type CheckResult = "one_face" | "no_face" | "multiple_faces" | "camera_off";
export type BreakReason = "tea" | "lunch" | "prayer" | "call" | "other";

export interface ProctoringState {
  enabled: boolean;
  serverTime: string;
  checkIntervalSeconds: { min: number; max: number };
  session: { id: string; camera: CameraStatus; startedAt: string } | null;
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
  cameraIssue?: string;
}
