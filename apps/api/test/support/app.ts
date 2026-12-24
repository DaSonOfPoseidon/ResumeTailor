import { All, Controller, Req, type INestApplication } from '@nestjs/common';
import type { Request } from 'express';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { generateKeyPair, exportJWK, SignJWT, type JWK, type CryptoKey } from 'jose';
import { AppModule } from '../../src/app.module.js';
import { ENV, loadEnv, type Env } from '../../src/config/env.js';
import { configureApp } from '../../src/configure-app.js';
import { JobsRuntime } from '../../src/jobs/jobs.module.js';
import { PromptVersionSync } from '../../src/llm/llm.module.js';
import { TemplateSync } from '../../src/render/template-sync.js';
import { ACCESS_JWKS } from '../../src/security/access.guard.js';

export const TEAM_DOMAIN = 'team.cloudflareaccess.com';
export const AUD = 'test-aud-tag';
export const APP_ORIGIN = 'https://resumetailor.example.org';

// A throwaway, well-formed environment; the password passes the forbidden-default check
export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://rt_app:Zq7vK2mXp9LdR4tYb8NcW3hJ@localhost:5432/resumetailor',
    APP_ORIGIN,
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUD,
    ALLOWED_EMAILS: 'Owner@Example.org',
    ...overrides,
  });
}

export type TestKey = { kid: string; privateKey: CryptoKey; publicJwk: JWK };

export async function makeKey(kid: string): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  return { kid, privateKey, publicJwk };
}

export type TokenOptions = {
  email?: unknown;
  aud?: string;
  iss?: string;
  expiresIn?: string | number;
  alg?: string;
};

// Mints an Access-style token signed by `key`
export async function mintToken(key: TestKey, options: TokenOptions = {}): Promise<string> {
  const claims = 'email' in options ? { email: options.email } : { email: 'owner@example.org' };
  return new SignJWT(claims as Record<string, unknown>)
    .setProtectedHeader({ alg: options.alg ?? 'RS256', kid: key.kid })
    .setIssuer(options.iss ?? `https://${TEAM_DOMAIN}`)
    .setAudience(options.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '5m')
    .sign(key.privateKey);
}

// A guarded route for the security tests: it answers 200 with the identity the guard set
@Controller('probe')
class ProbeController {
  @All()
  probe(@Req() req: Request): { user: Request['user'] } {
    return { user: req.user };
  }
}

export type TestAppOptions = {
  // Starts pg-boss and records the task prompts against `env.DATABASE_URL`, which must then point at a
  // migrated database. Without it the job runtime and the prompt sync are switched off, so tests that
  // need no database still boot the whole app.
  database?: boolean;
  // Replaces providers (a mock model, say) before the app is built
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
};

export async function createTestApp(
  env: Env,
  jwks?: unknown,
  options: TestAppOptions = {},
): Promise<INestApplication> {
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: [ProbeController],
  })
    .overrideProvider(ENV)
    .useValue(env);
  if (jwks !== undefined) {
    builder = builder.overrideProvider(ACCESS_JWKS).useValue(jwks);
  }
  if (options.database !== true) {
    // no lifecycle hooks: nothing connects to Postgres
    builder = builder.overrideProvider(JobsRuntime).useValue({});
    builder = builder.overrideProvider(PromptVersionSync).useValue({});
    builder = builder.overrideProvider(TemplateSync).useValue({});
  }
  if (options.configure) {
    builder = options.configure(builder);
  }
  const app = (await builder.compile()).createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}
