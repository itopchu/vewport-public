import { HttpException, HttpStatus } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const INVALID_BODY_TYPES = new Set([
  'entity.parse.failed',
  'request.size.invalid',
  'request.aborted',
  'querystring.parse.rangeError',
]);
const BODY_LIMIT_TYPES = new Set(['entity.too.large', 'parameters.too.many']);
const REPRESENTATION_TYPES = new Set(['charset.unsupported', 'encoding.unsupported']);

/** Runs after body-parser and before Nest converts native parser exceptions. */
export function sanitizeRequestBodyError(
  exception: unknown,
  _request: Request,
  _response: Response,
  next: NextFunction,
): void {
  if (
    !(exception instanceof Error) ||
    !('status' in exception) ||
    !('statusCode' in exception) ||
    !('expose' in exception) ||
    exception.expose !== true ||
    exception.status !== exception.statusCode
  ) {
    next(exception);
    return;
  }

  const status = exception.status;
  if (
    status !== HttpStatus.BAD_REQUEST &&
    status !== HttpStatus.PAYLOAD_TOO_LARGE &&
    status !== HttpStatus.UNSUPPORTED_MEDIA_TYPE
  ) {
    next(exception);
    return;
  }
  const type = 'type' in exception ? exception.type : undefined;
  const code = 'code' in exception ? exception.code : undefined;
  let message: string | undefined;

  if (status === HttpStatus.BAD_REQUEST) {
    if (typeof type === 'string' && INVALID_BODY_TYPES.has(type)) {
      message = 'Request body is invalid';
    } else if (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR' || code === 'Z_NEED_DICT') {
      message = 'Compressed request body is invalid';
    }
  } else if (
    status === HttpStatus.PAYLOAD_TOO_LARGE &&
    typeof type === 'string' &&
    BODY_LIMIT_TYPES.has(type)
  ) {
    message = 'Request body exceeds its size or complexity limit';
  } else if (
    status === HttpStatus.UNSUPPORTED_MEDIA_TYPE &&
    typeof type === 'string' &&
    REPRESENTATION_TYPES.has(type)
  ) {
    message = 'Request body encoding is unsupported';
  }

  if (message === undefined) {
    // Unknown errors and verification/stream failures retain their owning policy.
    next(exception);
    return;
  }

  // Do not retain parser bodies, native messages/stacks or cause/custom fields.
  next(new HttpException(message, status));
}
