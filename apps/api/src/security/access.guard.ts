import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey,
  type RemoteJWKSetOptions,
} from 'jose';
import { ENV, type Env } from '../config/env.js';
import { IS_PUBLIC_KEY } from './public.decorator.js';

// The verified identity, set on the request for later handlers
declare module 'express-serve-static-core' {
  interface Request {
    user?: { email: string };
  }
}

export const ACCESS_JWKS = Symbol('ACCESS_JWKS');

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function accessCertsUrl(teamDomain: string): URL {
  return new URL(`https://${teamDomain}/cdn-cgi/access/certs`);
}

// jose caches the keys for 10 minutes and refetches when a token names an unknown kid, at most
// once per cooldown (30s by default), so a rotated Cloudflare key verifies without a restart
export function createAccessJwks(url: URL, options?: RemoteJWKSetOptions): JWTVerifyGetKey {
  return createRemoteJWKSet(url, options);
}

export const accessJwksProvider = {
  provide: ACCESS_JWKS,
  inject: [ENV],
  useFactory: (env: Env): JWTVerifyGetKey =>
    createAccessJwks(accessCertsUrl(env.CF_ACCESS_TEAM_DOMAIN)),
};

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
    @Inject(ACCESS_JWKS) private readonly jwks: JWTVerifyGetKey,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    const req = context.switchToHttp().getRequest<Request>();
    const email = this.devEmail(req) ?? (await this.verifiedEmail(req));
    if (email === undefined) {
      throw new ForbiddenException({ error: 'forbidden' });
    }
    req.user = { email };
    return true;
  }

  // Local development only: a loopback request passes as DEV_ACCESS_EMAIL. A request that came
  // through the tunnel (it carries Cloudflare's header) is never treated as local, even if
  // cloudflared runs on this machine.
  private devEmail(req: Request): string | undefined {
    if (this.env.NODE_ENV !== 'development' || this.env.DEV_ACCESS_EMAIL === undefined) {
      return undefined;
    }
    const address = req.socket?.remoteAddress;
    if (address === undefined || !LOOPBACK_ADDRESSES.has(address)) {
      return undefined;
    }
    if (req.headers['cf-connecting-ip'] !== undefined) {
      return undefined;
    }
    return this.env.DEV_ACCESS_EMAIL.toLowerCase();
  }

  private async verifiedEmail(req: Request): Promise<string | undefined> {
    const token = req.headers['cf-access-jwt-assertion'];
    if (typeof token !== 'string' || token === '') {
      return undefined;
    }
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: `https://${this.env.CF_ACCESS_TEAM_DOMAIN}`,
        audience: this.env.CF_ACCESS_AUD,
        algorithms: ['RS256'],
      });
      const email = typeof payload['email'] === 'string' ? payload['email'].toLowerCase() : '';
      return this.env.ALLOWED_EMAILS.includes(email) ? email : undefined;
    } catch {
      // Any verification failure (signature, kid, exp, aud, iss, alg, unreachable JWKS) is a 403
      return undefined;
    }
  }
}
