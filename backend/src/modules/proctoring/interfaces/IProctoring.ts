import {ObjectId} from 'mongodb';
import {BREAK_REASONS, CAMERA_STATUSES, CHECK_RESULTS, SCREEN_STATUSES} from '../constants.js';

export type CameraStatus = (typeof CAMERA_STATUSES)[number];
export type ScreenStatus = (typeof SCREEN_STATUSES)[number];
export type CheckResult = (typeof CHECK_RESULTS)[number];
export type BreakReason = (typeof BREAK_REASONS)[number];
export type FlagType =
  | 'absent'
  | 'multiple_people'
  | 'camera_off'
  | 'break_overdue'
  | 'break_limit';

/** One monitored period: check-in to check-out for experts, login to logout for everyone else. */
export interface IProctoringSession {
  _id?: ObjectId;
  userId: ObjectId;
  status: 'active' | 'ended';
  camera: CameraStatus;
  /** Only whether the screen was shared; its content is never sent to us. */
  screen?: ScreenStatus;
  consentVersion: string;
  startedAt: Date;
  /** Only checks after this moment are judged together; reset when a break ends. */
  checksSince: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
}

/** The outcome of one camera check. Only incidents keep pictures, in proctoring_photos. */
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
  mode: 'shadow' | 'on';
  /** Only for incidents that are emailed. */
  email?: 'pending' | 'sent' | 'failed' | 'skipped';
  status: 'open' | 'confirmed' | 'dismissed';
  createdAt: Date;
  /** Only for incidents ('absent'): null while the person is still away. */
  endedAt?: Date | null;
  /** Only for incidents: the last time the browser confirmed that nobody was there. */
  lastAwayAt?: Date;
}

/** A camera picture that proves an incident. */
export interface IProctoringPhoto {
  _id?: ObjectId;
  flagId: ObjectId;
  userId: ObjectId;
  jpeg: Buffer;
  createdAt: Date;
  /** TTL: MongoDB deletes the document at this time. */
  expiresAt: Date;
}

export interface ProctoringState {
  enabled: boolean;
  /** Lets the browser correct its countdown when its own clock is wrong. */
  serverTime: Date;
  checkIntervalSeconds: {min: number; max: number};
  session: {
    id: string;
    camera: CameraStatus;
    /** The browser asks again when the notice has changed since the person agreed. */
    consentVersion: string;
    startedAt: Date;
  } | null;
  absenceSeconds: {warning: number; urgent: number; incident: number};
  incidentPhotoIntervalSeconds: number;
  /** When the incident that is still going on started. */
  incidentSince: Date | null;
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
