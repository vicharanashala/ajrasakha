import {IsBase64, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min} from 'class-validator';
import {
  BREAK_REASONS,
  CAMERA_STATUSES,
  CHECK_RESULTS,
  MAX_BREAK_MINUTES,
  MAX_PHOTO_LENGTH,
  SCREEN_STATUSES,
} from '../constants.js';
import {BreakReason, CameraStatus, CheckResult, ScreenStatus} from '../interfaces/IProctoring.js';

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

export class RecordProctoringCheckBody {
  @IsIn([...CHECK_RESULTS])
  result: CheckResult;
}

export class ReportIncidentBody {
  /** Base64 JPEG. Missing when the browser could not take a picture. */
  @IsOptional()
  @IsBase64()
  @MaxLength(MAX_PHOTO_LENGTH)
  photo?: string;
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
  RecordProctoringCheckBody,
  ReportIncidentBody,
  StartProctoringBreakBody,
  ExtendProctoringBreakBody,
];
