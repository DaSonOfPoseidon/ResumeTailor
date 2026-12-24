import {
  ConflictException,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RenderBusyError, RenderCancelledError } from './render-pool.js';
import { RenderError } from './typst.js';

// The answer for a render that gave nothing. Nothing else of its error is passed on or logged, because an
// error can quote the document.
export function renderFailure(error: unknown) {
  if (error instanceof RenderBusyError) {
    return new ServiceUnavailableException(error.message);
  }
  if (error instanceof RenderCancelledError) {
    return new ConflictException(error.message);
  }
  return new InternalServerErrorException(
    (error instanceof RenderError ? error : new RenderError()).message,
  );
}
