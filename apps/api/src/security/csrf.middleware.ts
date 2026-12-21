import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ENV, type Env } from '../config/env.js';

const COOKIE = 'XSRF-TOKEN';
const HEADER = 'x-xsrf-token';
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// 32 random bytes, base64url
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Double-submit cookie plus an Origin check. Angular's default XSRF names match.
@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  private readonly origin: string;

  constructor(@Inject(ENV) env: Env) {
    // Compare origins, so a trailing slash in APP_ORIGIN does not matter
    this.origin = new URL(env.APP_ORIGIN).origin;
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const cookie = req.cookies?.[COOKIE] as unknown;
    const hasCookie = typeof cookie === 'string' && TOKEN_FORMAT.test(cookie);

    if (STATE_CHANGING.has(req.method)) {
      const header = req.headers[HEADER];
      if (
        !hasCookie ||
        typeof header !== 'string' ||
        !sameToken(header, cookie) ||
        req.headers.origin !== this.origin
      ) {
        res.status(403).json({ error: 'csrf' });
        return;
      }
    } else if (req.method === 'GET' && !hasCookie) {
      res.cookie(COOKIE, randomBytes(32).toString('base64url'), {
        sameSite: 'strict',
        secure: true,
        path: '/',
        httpOnly: false,
      });
    }
    next();
  }
}
