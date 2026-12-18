import { Pool } from 'pg';
import { startTestDb, type TestDb } from './pg.js';

let testDb: TestDb;
let pool: Pool;

beforeAll(async () => {
  testDb = await startTestDb();
  pool = new Pool({ connectionString: testDb.urls.superuser });
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.stop();
});

describe('init-roles.sh', () => {
  it('creates the four login roles, and only rt_verify may create databases', async () => {
    const { rows } = await pool.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolcreatedb: boolean;
    }>(
      `SELECT rolname, rolcanlogin, rolcreatedb FROM pg_roles WHERE rolname LIKE 'rt\\_%' ORDER BY rolname`,
    );
    expect(rows).toEqual([
      { rolname: 'rt_app', rolcanlogin: true, rolcreatedb: false },
      { rolname: 'rt_backup', rolcanlogin: true, rolcreatedb: false },
      { rolname: 'rt_migrate', rolcanlogin: true, rolcreatedb: false },
      { rolname: 'rt_verify', rolcanlogin: true, rolcreatedb: true },
    ]);
  });

  it('makes rt_migrate own the resumetailor database and keeps PUBLIC out of schema public', async () => {
    const owner = await pool.query<{ owner: string }>(
      `SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = 'resumetailor'`,
    );
    expect(owner.rows[0].owner).toBe('rt_migrate');
    const create = await pool.query<{ allowed: boolean }>(
      `SELECT has_schema_privilege('rt_app', 'public', 'CREATE') AS allowed`,
    );
    expect(create.rows[0].allowed).toBe(false);
  });

  it('lets each role log in with its own password', async () => {
    for (const role of ['rt_migrate', 'rt_app', 'rt_backup', 'rt_verify'] as const) {
      const rolePool = new Pool({ connectionString: testDb.urls[role] });
      try {
        const { rows } = await rolePool.query<{ current_user: string }>('SELECT current_user');
        expect(rows[0].current_user).toBe(role);
      } finally {
        await rolePool.end();
      }
    }
  });
});
