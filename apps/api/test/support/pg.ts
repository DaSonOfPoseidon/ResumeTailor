import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../../src/db/migrate.js';

type RoleName = 'superuser' | 'rt_migrate' | 'rt_app' | 'rt_backup' | 'rt_verify';

export type TestDb = {
  urls: Record<RoleName, string>;
  migrate(): Promise<void>;
  // Runs a command inside the Postgres container (it has pg_dump and pg_restore)
  exec(
    command: string[],
    env?: Record<string, string>,
  ): Promise<{ exitCode: number; output: string }>;
  stop(): Promise<void>;
};

const DATABASE = 'resumetailor';
// Throwaway passwords for a container that lives for one test file; long enough and free of known
// defaults, so a URL built from them passes the app's own environment check
const PASSWORDS: Record<RoleName, string> = {
  superuser: 'tSu-k3Jx9QvLm2Zp7RtWn4Yb-0001',
  rt_migrate: 'tMg-k3Jx9QvLm2Zp7RtWn4Yb-0002',
  rt_app: 'tAp-k3Jx9QvLm2Zp7RtWn4Yb-0003',
  rt_backup: 'tBk-k3Jx9QvLm2Zp7RtWn4Yb-0004',
  rt_verify: 'tVf-k3Jx9QvLm2Zp7RtWn4Yb-0005',
};

const INIT_ROLES = fileURLToPath(new URL('../../../../ops/db/init-roles.sh', import.meta.url));

// Starts a disposable Postgres 16 with the four roles created by ops/db/init-roles.sh. Needs Docker.
export async function startTestDb(): Promise<TestDb> {
  const container = await new PostgreSqlContainer('postgres:16-alpine')
    .withUsername('postgres')
    .withPassword(PASSWORDS.superuser)
    .withEnvironment({
      RT_MIGRATE_PASSWORD: PASSWORDS.rt_migrate,
      RT_APP_PASSWORD: PASSWORDS.rt_app,
      RT_BACKUP_PASSWORD: PASSWORDS.rt_backup,
      RT_VERIFY_PASSWORD: PASSWORDS.rt_verify,
    })
    .withCopyFilesToContainer([
      { source: INIT_ROLES, target: '/docker-entrypoint-initdb.d/init-roles.sh', mode: 0o755 },
    ])
    .start();

  const urlFor = (role: RoleName) => {
    const user = role === 'superuser' ? 'postgres' : role;
    const password = encodeURIComponent(PASSWORDS[role]);
    return `postgres://${user}:${password}@${container.getHost()}:${container.getPort()}/${DATABASE}`;
  };
  const urls: Record<RoleName, string> = {
    superuser: urlFor('superuser'),
    rt_migrate: urlFor('rt_migrate'),
    rt_app: urlFor('rt_app'),
    rt_backup: urlFor('rt_backup'),
    rt_verify: urlFor('rt_verify'),
  };

  return {
    urls,
    // the same steps as `npm run db:migrate`, run as rt_migrate
    async migrate() {
      await runMigrations(urls.rt_migrate);
    },
    async exec(command, env) {
      const { exitCode, output } = await container.exec(command, { env });
      return { exitCode, output };
    },
    async stop() {
      await container.stop();
    },
  };
}
