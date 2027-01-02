import {IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min} from 'class-validator';
import {
  ABSENCE_SECONDS,
  BREAK_REASONS,
  CAMERA_STATUSES,
  MAX_BREAK_MINUTES,
  SCREEN_STATUSES,
} from '../constants.js';
import {BreakReason, CameraStatus, ScreenStatus} from '../interfaces/IProctoring.js';

export class StartProctoringSessionBody {
  @IsIn([...CAMERA_STATUSES])
  camera: CameraStatus;

  @IsOptional()
  @IsIn([...SCREEN_STATUSES])
  screen?: ScreenStatus;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  consentVersion: string;
}

export class ReportIncidentBody {
  /** How long the person has been away so far. */
  @IsInt()
  @Min(ABSENCE_SECONDS.incident)
  awaySeconds: number;
}

export class StartProctoringBreakBody {
  @IsInt()
  @Min(1)
  @Max(MAX_BREAK_MINUTES)
  minutes: number;

  @IsIn([...BREAK_REASONS])
  reason: BreakReason;
}

export class ExtendProctoringBreakBody {
  @IsInt()
  @Min(1)
  @Max(MAX_BREAK_MINUTES)
  minutes: number;
}

export const PROCTORING_VALIDATORS = [
  StartProctoringSessionBody,
  ReportIncidentBody,
  StartProctoringBreakBody,
  ExtendProctoringBreakBody,
];
