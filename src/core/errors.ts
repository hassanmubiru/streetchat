import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableException,
  UploadRejected,
} from 'streetjs';

/**
 * Machine-readable error codes. These are stable identifiers a client can rely
 * on; the human-readable message may change.
 */
export const ErrorCode = {
  VALIDATION: 'VALIDATION_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  ACCOUNT_BANNED: 'ACCOUNT_BANNED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_REPLAY: 'TOKEN_REPLAY',
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_FOUND: 'NOT_FOUND',
  FORBIDDEN: 'FORBIDDEN',
  UNAUTHORIZED: 'UNAUTHORIZED',
  CONFLICT: 'CONFLICT',
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  UNPROCESSABLE: 'UNPROCESSABLE',
  USER_BLOCKED: 'USER_BLOCKED',
  BLOCKED_BY_USER: 'BLOCKED_BY_USER',
  SELF_OPERATION: 'SELF_OPERATION',
  CONVERSATION_FULL: 'CONVERSATION_FULL',
  MESSAGE_TOO_LARGE: 'MESSAGE_TOO_LARGE',
  UPLOAD_REJECTED: 'UPLOAD_REJECTED',
  UPLOAD_TOO_LARGE: 'UPLOAD_TOO_LARGE',
  UPLOAD_UNSUPPORTED: 'UPLOAD_UNSUPPORTED',
  EMAIL_ALREADY_VERIFIED: 'EMAIL_ALREADY_VERIFIED',
  INTERNAL: 'INTERNAL',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  BAD_REQUEST: 'BAD_REQUEST',
  TOO_MANY_MEMBERS: 'TOO_MANY_MEMBERS',
  OPERATION_NOT_ALLOWED: 'OPERATION_NOT_ALLOWED',
} as const;

export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface ApiErrorOptions {
  code?: ErrorCodeType;
  details?: unknown;
}

/** Application error with a stable machine-readable code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCodeType;
  readonly details?: unknown;

  constructor(status: number, message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = options.code ?? defaultCodeFor(status);
    this.details = options.details;
  }
}

function defaultCodeFor(status: number): ErrorCodeType {
  switch (status) {
    case 400:
      return ErrorCode.BAD_REQUEST;
    case 401:
      return ErrorCode.UNAUTHORIZED;
    case 403:
      return ErrorCode.FORBIDDEN;
    case 404:
      return ErrorCode.NOT_FOUND;
    case 409:
      return ErrorCode.CONFLICT;
    case 422:
      return ErrorCode.UNPROCESSABLE;
    case 429:
      return ErrorCode.RATE_LIMITED;
    case 503:
      return ErrorCode.SERVICE_UNAVAILABLE;
    default:
      return ErrorCode.INTERNAL;
  }
}

// Convenience constructors ---------------------------------------------------

export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, message, { code: ErrorCode.BAD_REQUEST, details });
}

export function validationError(details: unknown): ApiError {
  return new ApiError(400, 'Validation failed', { code: ErrorCode.VALIDATION, details });
}

export function invalidCredentials(message = 'Invalid credentials'): ApiError {
  return new ApiError(401, message, { code: ErrorCode.INVALID_CREDENTIALS });
}

export function unauthorized(message = 'Unauthorized'): ApiError {
  return new ApiError(401, message, { code: ErrorCode.UNAUTHORIZED });
}

export function forbidden(message = 'Forbidden'): ApiError {
  return new ApiError(403, message, { code: ErrorCode.FORBIDDEN });
}

export function notFound(message = 'Not found'): ApiError {
  return new ApiError(404, message, { code: ErrorCode.NOT_FOUND });
}

export function conflict(message: string, details?: unknown): ApiError {
  return new ApiError(409, message, { code: ErrorCode.CONFLICT, details });
}

export function alreadyExists(message = 'Resource already exists'): ApiError {
  return new ApiError(409, message, { code: ErrorCode.ALREADY_EXISTS });
}

export function unprocessable(message: string, details?: unknown): ApiError {
  return new ApiError(422, message, { code: ErrorCode.UNPROCESSABLE, details });
}

export function internal(message = 'Internal server error'): ApiError {
  return new ApiError(500, message, { code: ErrorCode.INTERNAL });
}

export function serviceUnavailable(message = 'Service unavailable'): ApiError {
  return new ApiError(503, message, { code: ErrorCode.SERVICE_UNAVAILABLE });
}

export function providerError(message: string, details?: unknown): ApiError {
  return new ApiError(502, message, { code: ErrorCode.PROVIDER_ERROR, details });
}

export function rateLimited(message = 'Too many requests'): ApiError {
  return new ApiError(429, message, { code: ErrorCode.RATE_LIMITED });
}

/**
 * Normalize any thrown value into an {@link ApiError} so the response
 * middleware can produce a consistent error envelope.
 */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof UnauthorizedException) return new ApiError(401, err.message, { code: ErrorCode.UNAUTHORIZED });
  if (err instanceof ForbiddenException) return new ApiError(403, err.message, { code: ErrorCode.FORBIDDEN });
  if (err instanceof NotFoundException) return new ApiError(404, err.message, { code: ErrorCode.NOT_FOUND });
  if (err instanceof ConflictException) return new ApiError(409, err.message, { code: ErrorCode.CONFLICT });
  if (err instanceof UnprocessableException)
    return new ApiError(422, err.message, { code: ErrorCode.UNPROCESSABLE, details: err.details });
  if (err instanceof UploadRejected)
    return new ApiError(err.status, err.message, {
      code: err.code === 'TOO_LARGE' ? ErrorCode.UPLOAD_TOO_LARGE : ErrorCode.UPLOAD_REJECTED,
    });
  if (err instanceof BadRequestException)
    return new ApiError(400, err.message, { code: ErrorCode.BAD_REQUEST, details: err.details });
  if (err instanceof ServiceUnavailableException)
    return new ApiError(503, err.message, { code: ErrorCode.SERVICE_UNAVAILABLE });
  if (err instanceof InternalException) return new ApiError(500, err.message, { code: ErrorCode.INTERNAL });
  if (err instanceof Error && 'status' in err && typeof (err as { status: unknown }).status === 'number') {
    const s = (err as { status: number }).status;
    const details = 'details' in err ? (err as { details?: unknown }).details : undefined;
    return new ApiError(s, err.message, { details });
  }
  if (err instanceof Error) return new ApiError(500, 'Internal server error', { code: ErrorCode.INTERNAL });
  return new ApiError(500, 'Internal server error', { code: ErrorCode.INTERNAL });
}
