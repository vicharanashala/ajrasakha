import crypto from 'crypto';
import { logger } from '#root/utils/logger.js';
import {
  IsArray,
  IsDefined,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
  ValidationError,
} from 'class-validator';
import {
  Middleware,
  ExpressErrorMiddlewareInterface,
  HttpError,
  UnauthorizedError,
} from 'routing-controllers';
import { Request, Response } from 'express';
import { JSONSchema } from 'class-validator-jsonschema';
import { Type } from 'class-transformer';

export class ErrorResponse<T> {
  message: string;
  errors?: T;
  errorId?: string;

  constructor(message: string, errors?: T, errorId?: string) {
    if (errors) this.errors = errors;
    this.message = message;
    if (errorId) this.errorId = errorId;
  }
}

class ValidationErrorResponse {
  @JSONSchema({
    type: 'object',
    description: 'The object that was validated.',
    readOnly: true,
  })
  @IsObject()
  target!: object;

  @JSONSchema({
    type: 'string',
    description: 'The property that failed validation.',
    readOnly: true,
  })
  @IsString()
  @IsDefined()
  property!: string;

  @JSONSchema({
    type: 'object',
    description: 'The value that failed validation.',
    readOnly: true,
  })
  value: any;

  @JSONSchema({
    type: 'object',
    description: 'Constraints that failed validation with error messages.',
    readOnly: true,
  })
  @IsObject()
  constraints!: { [type: string]: string };

  @JSONSchema({
    type: 'array',
    format: 'ValidationErrorResponse',
    description: 'Contains all nested validation errors of the property.',
    readOnly: true,
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ValidationErrorResponse)
  children!: ValidationErrorResponse[];

  @JSONSchema({
    type: 'object',
    description: 'Contains all nested validation errors of the property.',
    readOnly: true,
  })
  @IsObject()
  @IsOptional()
  contexts!: { [type: string]: any };
}

class DefaultErrorResponse {
  @IsString()
  @JSONSchema({
    type: 'string',
    description: 'The error message.',
    readOnly: true,
  })
  message!: string;
}

class BadRequestErrorResponse {
  @JSONSchema({
    type: 'string',
    description: 'The error message.',
    readOnly: true,
  })
  @IsString()
  message!: string;

  @JSONSchema({
    type: 'object',
    description: 'The error details.',
    readOnly: true,
  })
  @IsObject()
  @ValidateNested()
  errors?: ValidationErrorResponse;
}

@Middleware({ type: 'after' })
export class HttpErrorHandler implements ExpressErrorMiddlewareInterface {
  error(error: any, request: Request, response: Response): void {
    const statusCode = error.httpCode || 500;
    const isServerError = statusCode >= 500;
    // Generate unique incident errorId strictly for 5xx server errors
    const errorId = isServerError
      ? `err_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
      : undefined;

    const logPayload = {
      message: error.message || 'Unhandled error',
      errorId,
      errors: error.errors,
      ...(isServerError ? { stack: error.stack } : {}),
      statusCode,
      url: request.originalUrl || request.url,
      method: request.method,
      ip: request.socket.remoteAddress || '-',
      callId: (request as any).callId || request.headers['x-call-id'],
    };

    if (isServerError) {
      logger.error(logPayload);
    } else {
      logger.warn(logPayload);
    }

    if (response.headersSent) {
      return;
    }

    if (error instanceof UnauthorizedError) {
      response
        .status(401)
        .json(
          new ErrorResponse<null>(
            'You are not authorized to access this resource.',
            null,
          ),
        );
    } else if (error instanceof HttpError) {
      if (
        'errors' in error &&
        (error.errors as any)[0] instanceof ValidationError
      ) {
        response
          .status(400)
          .json(
            new ErrorResponse<typeof error.errors>(error.message, error.errors),
          );
      } else {
        response
          .status(statusCode)
          .json(new ErrorResponse<null>(error.message, null, isServerError ? errorId : undefined));
      }
    } else if (error instanceof Error) {
      response.status(500).json(
        new ErrorResponse<null>(error.message, null, errorId)
      );
    } else {
      response
        .status(500)
        .json(new ErrorResponse<null>('An unexpected error occurred.', null, errorId));
    }
  }
}

export { DefaultErrorResponse, ValidationErrorResponse, BadRequestErrorResponse };
