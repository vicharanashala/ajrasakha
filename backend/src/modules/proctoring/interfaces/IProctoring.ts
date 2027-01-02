import {ObjectId} from 'mongodb';
import {BREAK_REASONS, CAMERA_STATUSES, SCREEN_STATUSES} from '../constants.js';

export type CameraStatus = (typeof CAMERA_STATUSES)[number];
export type ScreenStatus = (typeof SCREEN_STATUSES)[number];
export type BreakReason = (typeof BREAK_REASONS)[number];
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
  endedAt: Date | null;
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

/** One time someone was away from the camera for too long. No picture is taken. */
export interface IProctoringIncident {
  _id?: ObjectId;
  userId: ObjectId;
  sessionId: ObjectId;
  /** When the person left the camera's view. */
  startedAt: Date;
  /** When the person came back; null while still away. */
  endedAt: Date | null;
  /** The last time the browser confirmed that nobody was there. */
  lastAwayAt: Date;
}

export interface ProctoringState {
  enabled: boolean;
  /** Lets the browser correct its countdown when its own clock is wrong. */
  serverTime: Date;
  session: {
    id: string;
    camera: CameraStatus;
    /** The browser asks again when the notice has changed since the person agreed. */
    consentVersion: string;
    startedAt: Date;
  } | null;
  absenceSeconds: {warning: number; urgent: number; incident: number};
  incidentConfirmSeconds: number;
  /** When the person left, if an incident is still going on. */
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
