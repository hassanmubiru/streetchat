import { ApiError, ErrorCode } from '../../core/errors.js';

/** 413 with a stable machine-readable code for oversized uploads. */
export function uploadTooLarge(message = 'Uploaded file is too large'): ApiError {
  return new ApiError(413, message, { code: ErrorCode.UPLOAD_TOO_LARGE });
}
