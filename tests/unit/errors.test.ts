import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  ErrorCode,
  badRequest,
  validationError,
  invalidCredentials,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  alreadyExists,
  unprocessable,
  internal,
  serviceUnavailable,
  providerError,
  rateLimited,
  toApiError,
} from '../../src/core/errors.js';
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from 'streetjs';

describe('ApiError', () => {
  it('derives a default code from the status', () => {
    const err = new ApiError(404, 'missing');
    assert.equal(err.status, 404);
    assert.equal(err.code, ErrorCode.NOT_FOUND);
    assert.equal(err.name, 'ApiError');
  });

  it('honors an explicit code and details', () => {
    const err = new ApiError(401, 'nope', { code: ErrorCode.TOKEN_REPLAY, details: { family: 'f1' } });
    assert.equal(err.code, ErrorCode.TOKEN_REPLAY);
    assert.deepEqual(err.details, { family: 'f1' });
  });

  it('maps every status to the expected default code', () => {
    const cases: Array<[number, string]> = [
      [400, ErrorCode.BAD_REQUEST],
      [401, ErrorCode.UNAUTHORIZED],
      [403, ErrorCode.FORBIDDEN],
      [404, ErrorCode.NOT_FOUND],
      [409, ErrorCode.CONFLICT],
      [422, ErrorCode.UNPROCESSABLE],
      [429, ErrorCode.RATE_LIMITED],
      [503, ErrorCode.SERVICE_UNAVAILABLE],
      [500, ErrorCode.INTERNAL],
    ];
    for (const [status, code] of cases) {
      assert.equal(new ApiError(status, 'x').code, code, `status ${status}`);
    }
  });
});

describe('convenience constructors', () => {
  it('expose the correct status + code', () => {
    assert.equal(badRequest('x').status, 400);
    assert.equal(validationError({}).code, ErrorCode.VALIDATION);
    assert.equal(invalidCredentials().code, ErrorCode.INVALID_CREDENTIALS);
    assert.equal(unauthorized().status, 401);
    assert.equal(forbidden().status, 403);
    assert.equal(notFound().status, 404);
    assert.equal(conflict('x').code, ErrorCode.CONFLICT);
    assert.equal(alreadyExists().code, ErrorCode.ALREADY_EXISTS);
    assert.equal(unprocessable('x').status, 422);
    assert.equal(internal().code, ErrorCode.INTERNAL);
    assert.equal(serviceUnavailable().status, 503);
    assert.equal(providerError('x').status, 502);
    assert.equal(providerError('x').code, ErrorCode.PROVIDER_ERROR);
    assert.equal(rateLimited().status, 429);
  });
});

describe('toApiError', () => {
  it('passes ApiError through unchanged', () => {
    const err = new ApiError(403, 'denied', { code: ErrorCode.FORBIDDEN });
    assert.equal(toApiError(err), err);
  });

  it('maps framework exceptions to ApiError', () => {
    assert.equal(toApiError(new UnauthorizedException('u')).status, 401);
    assert.equal(toApiError(new NotFoundException('n')).code, ErrorCode.NOT_FOUND);
    assert.equal(toApiError(new ConflictException('c')).status, 409);
    assert.equal(toApiError(new BadRequestException('b')).code, ErrorCode.BAD_REQUEST);
  });

  it('preserves status from duck-typed errors', () => {
    const err = new Error('boom');
    (err as unknown as { status: number }).status = 418;
    assert.equal(toApiError(err).status, 418);
  });

  it('falls back to internal for unknown values', () => {
    assert.equal(toApiError(new Error('boom')).status, 500);
    assert.equal(toApiError('not an error').code, ErrorCode.INTERNAL);
  });
});
