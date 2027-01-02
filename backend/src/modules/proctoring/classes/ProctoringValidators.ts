import {IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min} from 'class-validator';
import {
  BREAK_REASONS,
  CAMERA_STATUSES,
  CHECK_RESULTS,
  MAX_BREAK_MINUTES,
} from '../constants.js';
import {BreakReason, CameraStatus, CheckResult} from '../interfaces/IProctoring.js';

export class StartProctoringSessionBody {
  @IsIn([...CAMERA_STATUSES])
  camera: CameraStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  cameraIssue?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  consentVersion: string;
}

export class RecordProctoringCheckBody {
  @IsIn([...CHECK_RESULTS])
  result: CheckResult;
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
  StartProctoringBreakBody,
  ExtendProctoringBreakBody,
];
