import * as z from 'zod';

// Case-insensitive substrings that mark a password as a framework or documentation default
const FORBIDDEN_PASSWORD_PARTS = [
  'change-me',
  'changeme',
  'password',
  'postgres',
  'secret',
  'example',
];
const MIN_PASSWORD_LENGTH = 24;

function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  const lower = password.toLowerCase();
  const found = FORBIDDEN_PASSWORD_PARTS.find((part) => lower.includes(part));
  return found ? `password contains the known default "${found}"` : undefined;
}

function decodePassword(url: URL): string {
  try {
    return decodeURIComponent(url.password);
  } catch {
    return url.password;
  }
}

// A blank value (KEY= in .env, or ${KEY:-} in compose) means "not set"
const unsetWhenBlank = (value: unknown) => (value === '' ? undefined : value);
const optionalString = z.preprocess(unsetWhenBlank, z.string().optional());

const emailList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  )
  .pipe(z.array(z.email()).min(1));

const databaseUrl = z.url({ protocol: /^postgres(ql)?$/ }).superRefine((value, ctx) => {
  // z.url() reports a malformed URL itself; its refinements still run, so skip them here
  if (!URL.canParse(value)) {
    return;
  }
  const problem = passwordProblem(decodePassword(new URL(value)));
  if (problem) {
    ctx.addIssue({ code: 'custom', message: problem });
  }
});

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: databaseUrl,
    // another scheme has no origin a browser would send
    APP_ORIGIN: z.url({ protocol: /^https?$/ }),
    // the bare host name: the app puts https:// in front of it
    CF_ACCESS_TEAM_DOMAIN: z
      .string()
      .regex(
        /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
        'must be a host name, such as team.cloudflareaccess.com',
      )
      .toLowerCase(),
    CF_ACCESS_AUD: z.string().min(1),
    ALLOWED_EMAILS: emailList,
    DEV_ACCESS_EMAIL: z.preprocess(unsetWhenBlank, z.email().optional()),
    ANTHROPIC_API_KEY: optionalString,
    OPENAI_API_KEY: optionalString,
    GOOGLE_GENERATIVE_AI_API_KEY: optionalString,
    OPENROUTER_API_KEY: optionalString,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.DEV_ACCESS_EMAIL !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_ACCESS_EMAIL'],
        message: 'must not be set when NODE_ENV is production',
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: Readonly<Record<string, string | undefined>>): Env {
  const result = EnvSchema.safeParse(source);
  if (result.success) {
    return result.data;
  }
  const problems = result.error.issues.map(
    (issue) => `${issue.path.join('.') || '(env)'}: ${issue.message}`,
  );
  throw new Error(`Invalid environment:\n${problems.join('\n')}`);
}
