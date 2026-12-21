import {createLogger, format, transports} from 'winston';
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
import {NextFunction, Request, Response} from 'express';
import {JSONSchema} from 'class-validator-jsonschema';
import { Type } from 'class-transformer';
import * as Sentry from '@sentry/node';

const logger = createLogger({
  level: 'info',
  format: format.combine(format.timestamp(), format.prettyPrint()),
  transports: [
    //
    // - Write all logs with importance level of `error` or higher to `error.log`
    //   (i.e., error, fatal, but not other levels)
    //
    new transports.File({filename: 'error.log', level: 'error'}),
    //
    // - Write all logs with importance level of `info` or higher to `combined.log`
    //   (i.e., fatal, error, warn, and info, but not trace)
    //
    //new transports.File({filename: 'combined.log'}), "uncomment this line to log all messages to combined.log",
  ],
});

export class ErrorResponse<T> {
  message: string;
  errors?: T;
  sentryEventId?: string;

  constructor(message: string, errors?: T, sentryEventId?: string) {
    if (errors) this.errors = errors;
    this.message = message;
    if (sentryEventId) this.sentryEventId = sentryEventId;
  }
}

class ValidationErrorResponse {
  @JSONSchema({
    type: 'object',
    description: 'The object that was validated.',
    readOnly: true,
  })
  @IsObject() // Ensures 'target' is an object
  target!: object;

  @JSONSchema({
    type: 'string',
    description: 'The property that failed validation.',
    readOnly: true,
  })
  @IsString() // Ensures 'property' is a string
  @IsDefined() // Makes 'property' a required field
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
  @IsObject() // Ensures 'constraints' is an object
  constraints!: {[type: string]: string};

  @JSONSchema({
    type: 'array',
    format: 'ValidationErrorResponse',
    description: 'Contains all nested validation errors of the property.',
    readOnly: true,
  })
  @IsArray() // Ensures 'children' is an array
  @ValidateNested({each: true})
  @Type(()=>ValidationErrorResponse) // Ensures each element inside 'children' is validated
  children!: ValidationErrorResponse[];

  @JSONSchema({
    type: 'object',
    description: 'Contains all nested validation errors of the property.',
    readOnly: true,
  })
  @IsObject() // Ensures 'contexts' is an object
  @IsOptional() // Makes 'contexts' optional
  contexts!: {[type: string]: any};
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

export const GENERIC_ERROR_MESSAGE = 'Internal Server Error!';
export function handleError(error: any, request: Request, response: Response): void {
  const status: number =
    error instanceof UnauthorizedError
      ? 401
      : typeof error?.httpCode === 'number'
        ? error.httpCode
        : typeof error?.status === 'number' // body-parser errors (413, 400 on bad JSON)
          ? error.status
          : 500;
  const isClientError = status >= 400 && status < 500;

  let eventId: string | undefined;
  if (!isClientError) {
    try {
      eventId = Sentry.captureException(error);
    } catch (sentryError) {
      console.error('Failed to capture error with Sentry:', sentryError);
    }
  }

  logger.error({
    method: request.method,
    url: request.originalUrl,
    message: error?.message ?? String(error),
    errors: error?.errors,
    stack: error?.stack,
    status,
    sentryEventId: eventId || 'none',
  });

  // If the response is already (partly) sent, there's nothing more we can send.
  if (response.headersSent) return;

  if (!isClientError) {
    response.status(status >= 500 ? status : 500).json(new ErrorResponse<null>(GENERIC_ERROR_MESSAGE, null, eventId));
    return;
  }

  if (error instanceof UnauthorizedError) {
    response.status(401).json(new ErrorResponse<null>('You are not authorized to access this resource.'));
  } else if (
    error instanceof HttpError &&
    Array.isArray((error as any).errors) &&
    (error as any).errors[0] instanceof ValidationError
  ) {
    response.status(400).json(new ErrorResponse(error.message, (error as any).errors));
  } else {
    response.status(status).json(new ErrorResponse<null>(error?.message || GENERIC_ERROR_MESSAGE));
  }
}

@Middleware({type: 'after'})
export class HttpErrorHandler implements ExpressErrorMiddlewareInterface {
  error(error: any, request: Request, response: Response, _next: NextFunction): void {
    handleError(error, request, response);
  }
}

export function globalErrorHandler(error: any, request: Request, response: Response, _next: NextFunction): void {
  handleError(error, request, response);
}

export {DefaultErrorResponse, ValidationErrorResponse, BadRequestErrorResponse};
