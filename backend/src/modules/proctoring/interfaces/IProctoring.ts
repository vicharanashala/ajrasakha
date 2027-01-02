import {ObjectId} from 'mongodb';
import {BREAK_REASONS, CAMERA_STATUSES, CHECK_RESULTS} from '../constants.js';

export type CameraStatus = (typeof CAMERA_STATUSES)[number];
export type CheckResult = (typeof CHECK_RESULTS)[number];
export type BreakReason = (typeof BREAK_REASONS)[number];
export type FlagType =
  | 'absent'
  | 'multiple_people'
  | 'camera_off'
  | 'break_overdue'
  | 'break_limit';

/** One expert's monitored period, from check-in to check-out. */
export interface IProctoringSession {
  _id?: ObjectId;
  userId: ObjectId;
  status: 'active' | 'ended';
  camera: CameraStatus;
  /** What the expert told us when they could not use a camera. */
  cameraIssue?: string;
  consentVersion: string;
  startedAt: Date;
  /** Only checks after this moment are judged together; reset when a break ends. */
  checksSince: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
}

/** The outcome of one camera check. Images never leave the browser. */
export interface IProctoringCheck {
  _id?: ObjectId;
  userId: ObjectId;
  sessionId: ObjectId;
  result: CheckResult;
  createdAt: Date;
  /** TTL: MongoDB deletes the document at this time. */
  expiresAt: Date;
}

export interface IProctoringBreak {
  _id?: ObjectId;
  userId: ObjectId;
  sessionId: ObjectId;
  reason: BreakReason;
  startedAt: Date;
  plannedEndAt: Date;
  endedAt: Date | null;
}

export interface IProctoringFlag {
  _id?: ObjectId;
  userId: ObjectId;
  sessionId: ObjectId;
  type: FlagType;
  evidence: Record<string, unknown>;
  mode: 'shadow';
  status: 'open' | 'confirmed' | 'dismissed';
  createdAt: Date;
}

export interface ProctoringState {
  enabled: boolean;
  /** Lets the browser correct its countdown when its own clock is wrong. */
  serverTime: Date;
  checkIntervalSeconds: {min: number; max: number};
  session: {id: string; camera: CameraStatus; startedAt: Date} | null;
  activeBreak: {
    id: string;
    reason: BreakReason;
    startedAt: Date;
    plannedEndAt: Date;
  } | null;
  breakMinutesUsedToday: number;
  breakDailyLimitMinutes: number;
  maxBreakMinutes: number;
}
