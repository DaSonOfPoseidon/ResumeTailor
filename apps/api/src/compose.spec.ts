import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { RENDERER_VERSION } from './render/typst.js';

type Service = {
  image?: string;
  build?: unknown;
  restart?: string;
  environment?: Record<string, string>;
  env_file?: { path: string; required: boolean }[];
  volumes?: string[];
  ports?: string[];
  network_mode?: string;
  depends_on?: Record<string, unknown>;
  labels?: Record<string, string>;
  mem_limit?: string;
  memswap_limit?: string;
  healthcheck?: { test: string[] };
};

const root = join(import.meta.dirname, '..', '..', '..');
const read = (name: string) => readFileSync(join(root, name), 'utf8');
const { services } = parse(read('docker-compose.yml')) as { services: Record<string, Service> };
const web = services['web']!;
const postgres = services['postgres']!;
const ollama = services['ollama']!;

describe('docker-compose.yml', () => {
  it('has exactly the services web, postgres and ollama, and all come back after a reboot', () => {
    expect(Object.keys(services).sort()).toEqual(['ollama', 'postgres', 'web']);
    for (const service of Object.values(services)) {
      expect(service.restart).toBe('unless-stopped');
      expect(service.healthcheck?.test[0]).toBe('CMD');
    }
  });

  it('mounts nothing into web, so the backups and their key stay out of its reach', () => {
    expect(web.volumes).toBeUndefined();
    // the whole list: a new mount from the host is added here on purpose
    const sources = Object.values(services).flatMap((service) =>
      (service.volumes ?? []).map((volume) => volume.split(':')[0]),
    );
    expect(sources.sort()).toEqual(['./ops/db/init-roles.sh', 'ollama', 'pgdata']);
    expect(JSON.stringify(services)).not.toMatch(/\/srv\/backups|docker\.sock/);
  });

  it("gives web no database password but rt_app's, inside DATABASE_URL", () => {
    const { DATABASE_URL, ...rest } = web.environment!;
    expect(DATABASE_URL).toContain('rt_app:${RT_APP_PASSWORD:?');
    expect(DATABASE_URL!.match(/PASSWORD/g)).toHaveLength(1);
    expect(JSON.stringify(rest)).not.toMatch(/PASSWORD/);
    // .env holds every role's password: only a file with nothing but provider keys may be passed on whole
    expect(web.env_file).toEqual([{ path: 'providers.env', required: false }]);
  });

  it('holds no secret itself: every password comes from the environment and must be set', () => {
    for (const [name, value] of Object.entries(postgres.environment!)) {
      expect(value).toMatch(new RegExp(`^\\$\\{${name}:\\?`));
    }
    expect(web.environment).not.toHaveProperty('DEV_ACCESS_EMAIL');
  });

  it('publishes only port 3020, behind the tunnel and Access', () => {
    expect(postgres.ports).toBeUndefined();
    expect(web.ports).toEqual(['3020:3000']);
    expect(web.labels).toMatchObject({
      'cloudflare-tunnel.enable': 'true',
      'cloudflare-tunnel.access': 'true',
      'cloudflare-tunnel.port': '3000',
      'wud.watch': 'false',
    });
    expect(web.labels).not.toHaveProperty('cloudflare-tunnel.access-bypass');
    // /api/health answers 503 until backups run, so it is switched on in .env
    expect(web.labels!['monitoring.http.path']).toBe('${MONITORING_PATH:-/api/health/live}');
  });

  it('limits the memory of web and of the model server, without swap', () => {
    expect([web.mem_limit, web.memswap_limit]).toEqual(['1536m', '1536m']);
    expect([ollama.mem_limit, ollama.memswap_limit]).toEqual(['10g', '10g']);
  });

  it('keeps the model server to the app: no published port, and no cloud models', () => {
    expect(ollama.ports).toBeUndefined();
    expect(ollama.network_mode).toBeUndefined();
    // a cloud model would send the text of a "local" provider to a hosted service
    expect(ollama.environment).toEqual({
      OLLAMA_MAX_LOADED_MODELS: '1',
      OLLAMA_NUM_PARALLEL: '1',
      OLLAMA_NO_CLOUD: '1',
    });
  });

  it('pins the model server to one version, keeps its models and checks it with its own program', () => {
    expect(ollama.image).toMatch(/^ollama\/ollama:\d+\.\d+\.\d+$/);
    expect(ollama.volumes).toEqual(['ollama:/root/.ollama']);
    expect(ollama.healthcheck?.test).toEqual(['CMD', 'ollama', 'list']);
    // only plain versions count as updates: no release candidate, no -rocm build
    const tags = new RegExp(ollama.labels!['wud.tag.include']!.replace('$$', '$'));
    expect(['0.40.25', '1.0.0'].every((tag) => tags.test(tag))).toBe(true);
    expect(['latest', 'rocm', '0.40.25-rocm', '0.40.26-rc1'].some((tag) => tags.test(tag))).toBe(
      false,
    );
  });

  // whoever uses another provider leaves it out, and the app runs while it is down
  it('starts web without waiting for the model server', () => {
    expect(Object.keys(web.depends_on!)).toEqual(['postgres']);
  });

  it('documents every variable it needs in .env.example', () => {
    const used = new Set(
      [...read('docker-compose.yml').matchAll(/(?<!\$)\$\{([A-Z0-9_]+)/g)].map((match) => match[1]),
    );
    const documented = new Set(
      [...read('.env.example').matchAll(/^([A-Z0-9_]+)=/gm)].map((match) => match[1]),
    );
    expect([...used].filter((name) => !documented.has(name))).toEqual([]);
  });
});

describe('the README', () => {
  // a bare name means `latest`, which moves, and the README says how large the downloads are
  it('pulls each local model by a tag', () => {
    const models = [...read('README.md').matchAll(/ollama pull (\S+)/g)].map((match) => match[1]);

    expect(models).toHaveLength(2);
    for (const model of models) {
      expect(model).toMatch(/^[\w.-]+:(?!latest$)[\w.-]+$/);
    }
  });

  // the app accepts far longer resumes and postings than the recommended values have room for
  it('says how much room its model settings leave, and what to do about a longer text', () => {
    const readme = read('README.md').replace(/\s+/g, ' ');
    const value = (field: string) =>
      Number(new RegExp(`\\| ${field} *\\| (\\d+)`).exec(readme)![1]);
    const left = value('Context tokens') - value('Max output tokens');

    expect(readme).toContain(`${left.toLocaleString('en-US')} tokens`);
    expect(readme).toContain('This text is too long for');
  });
});

describe('the image', () => {
  it('leaves secrets, history and local builds out of the build context', () => {
    const ignored = read('.dockerignore').split('\n');
    for (const entry of [
      '.git',
      '**/.env',
      '**/.env.*',
      '**/*.env',
      '**/node_modules',
      '**/dist',
    ]) {
      expect(ignored).toContain(entry);
    }
  });

  // npm puts a package below a workspace when the root already has another version of it. Left out of the
  // image, that other version is loaded instead, without an error.
  it('has the packages that npm installs below the workspaces it runs', () => {
    const { packages } = JSON.parse(read('package-lock.json')) as {
      packages: Record<string, { dev?: boolean }>;
    };
    const nested = Object.entries(packages)
      .filter(([, entry]) => entry.dev !== true)
      .map(([path]) => /^((?:apps\/api|packages\/shared)\/node_modules)\//.exec(path)?.[1])
      .filter((folder) => folder !== undefined);

    for (const folder of new Set(nested)) {
      expect(read('Dockerfile')).toContain(`COPY --from=build /app/${folder} ${folder}\n`);
    }
  });

  it('has the programs that read uploaded files', () => {
    expect(read('Dockerfile')).toMatch(/apt-get install[^&]*\bpoppler-utils\b/);
  });

  it('has the renderer, its fonts and the templates, checked as it is built', () => {
    const last = read('Dockerfile')
      .split(/^FROM /m)
      .at(-1)!;
    expect(read('Dockerfile')).toMatch(/fetch-render-tools\.sh \/opt\/render-tools$/m);
    expect(last).toContain('COPY --from=build /opt/render-tools /opt/render-tools\n');
    expect(last).toContain('COPY --from=build /app/apps/api/templates apps/api/templates\n');
    expect(last).toContain(
      `RUN /opt/render-tools/typst --version | grep -q '^${RENDERER_VERSION} '\n`,
    );
    expect(read('.dockerignore').split('\n')).toContain('!ops/fetch-render-tools.sh');
  });

  it('does not run as root', () => {
    const last = read('Dockerfile')
      .split(/^FROM /m)
      .at(-1)!;
    expect(last).toMatch(/^USER node$/m);
  });
});
