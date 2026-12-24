import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { generateText } from 'ai';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import type { Env } from '../config/env.js';
import { classifyError, isUnbilled, PermanentTaskError } from './errors.js';
import {
  createLanguageModel,
  type ModelConfigRevisionRow,
  type ModelProviderRow,
} from './providers.js';

// the names the tests below use; any other name is looked up as usual
const dns = vi.hoisted(() => ({ names: new Map<string, string[]>(), lookups: 0 }));
vi.mock('node:dns/promises', async (original) => {
  const real = await original<typeof import('node:dns/promises')>();
  return {
    ...real,
    lookup: async (host: string, options: { all: true }) => {
      const addresses = dns.names.get(host);
      if (addresses === undefined) {
        return real.lookup(host, options);
      }
      dns.lookups += 1;
      return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
  };
});

const env = {
  ANTHROPIC_API_KEY: 'k-anthropic',
  OPENAI_API_KEY: 'k-openai',
  GOOGLE_GENERATIVE_AI_API_KEY: 'k-google',
  OPENROUTER_API_KEY: 'k-openrouter',
} as Env;

const provider = (overrides: Partial<ModelProviderRow>): ModelProviderRow => ({
  id: 'p',
  name: 'my-provider',
  kind: 'openai_compatible',
  baseUrl: null,
  apiKeyEnv: null,
  locality: 'external',
  createdAt: new Date(),
  ...overrides,
});

const revision = (mode: ModelConfigRevisionRow['structuredOutputMode']) =>
  ({ modelId: 'the-model', structuredOutputMode: mode }) as ModelConfigRevisionRow;

// The provider packages build the model without any network traffic
describe('createLanguageModel', () => {
  it.each([
    ['anthropic', 'ANTHROPIC_API_KEY', 'anthropic'],
    ['openai', 'OPENAI_API_KEY', 'openai'],
    ['google', 'GOOGLE_GENERATIVE_AI_API_KEY', 'google'],
    ['openrouter', 'OPENROUTER_API_KEY', 'openrouter'],
  ] as const)(
    'builds a %s model from the key variable the provider names',
    (kind, apiKeyEnv, name) => {
      const model = createLanguageModel(
        provider({ kind, apiKeyEnv }),
        revision('native_schema'),
        env,
      );
      expect(model).toMatchObject({ modelId: 'the-model', specificationVersion: 'v4' });
      expect((model as unknown as { config: { provider: string } }).config.provider).toContain(
        name,
      );
    },
  );

  it('builds an ollama model and points it at the /api root of the host URL', () => {
    const model = createLanguageModel(
      provider({
        kind: 'ollama',
        locality: 'local',
        baseUrl: 'http://host.docker.internal:11434/',
      }),
      revision('prompted'),
      env,
    ) as unknown as { config: { url: (options: { path: string }) => string } };
    expect(model.config.url({ path: '/chat' })).toBe('http://host.docker.internal:11434/api/chat');
  });

  it('keeps an ollama URL that already ends in /api', () => {
    const model = createLanguageModel(
      provider({ kind: 'ollama', baseUrl: 'http://localhost:11434/api' }),
      revision('prompted'),
      env,
    ) as unknown as { config: { url: (options: { path: string }) => string } };
    expect(model.config.url({ path: '/chat' })).toBe('http://localhost:11434/api/chat');
  });

  it('sends the key an ollama provider names, and refuses to run when it is not set', () => {
    const build = (apiKeyEnv: string | null) =>
      createLanguageModel(
        provider({ kind: 'ollama', baseUrl: 'http://localhost:11434', apiKeyEnv }),
        revision('prompted'),
        env,
      ) as unknown as { config: { headers: () => Record<string, string> } };
    expect(new Headers(build('OPENAI_API_KEY').config.headers()).get('authorization')).toBe(
      'Bearer k-openai',
    );
    expect(new Headers(build(null).config.headers()).get('authorization')).toBeNull();
    expect(() => build('RT_PROVIDER_KEY_NOT_SET')).toThrow(/not set/);
  });

  it('sets supportsStructuredOutputs on an OpenAI-compatible model only for native_schema', () => {
    const build = (mode: ModelConfigRevisionRow['structuredOutputMode']) =>
      createLanguageModel(
        provider({ baseUrl: 'http://localhost:8080/v1', locality: 'local' }),
        revision(mode),
        env,
      ) as unknown as { supportsStructuredOutputs: boolean };
    expect(build('native_schema').supportsStructuredOutputs).toBe(true);
    expect(build('tool_call').supportsStructuredOutputs).toBe(false);
    expect(build('prompted').supportsStructuredOutputs).toBe(false);
  });

  it('refuses a hosted provider whose key variable is missing or unnamed', () => {
    expect(() =>
      createLanguageModel(
        provider({ kind: 'anthropic', apiKeyEnv: 'NOT_SET' }),
        revision('native_schema'),
        env,
      ),
    ).toThrow(PermanentTaskError);
    expect(() =>
      createLanguageModel(provider({ kind: 'openai' }), revision('native_schema'), env),
    ).toThrow(/no API key variable/);
  });

  it('reads a custom RT_PROVIDER_KEY_ variable from the process environment', () => {
    process.env['RT_PROVIDER_KEY_VLLM'] = 'k-vllm';
    try {
      expect(() =>
        createLanguageModel(
          provider({
            baseUrl: 'http://localhost:8080/v1',
            locality: 'local',
            apiKeyEnv: 'RT_PROVIDER_KEY_VLLM',
          }),
          revision('native_schema'),
          env,
        ),
      ).not.toThrow();
    } finally {
      delete process.env['RT_PROVIDER_KEY_VLLM'];
    }
  });

  it('fails loudly when a named custom key variable is unset or empty, instead of sending no key', () => {
    const local = provider({
      baseUrl: 'http://localhost:8080/v1',
      locality: 'local',
      apiKeyEnv: 'RT_PROVIDER_KEY_VLLM',
    });
    delete process.env['RT_PROVIDER_KEY_VLLM'];
    expect(() => createLanguageModel(local, revision('native_schema'), env)).toThrow(
      /RT_PROVIDER_KEY_VLLM.*not set/,
    );
    process.env['RT_PROVIDER_KEY_VLLM'] = '';
    try {
      expect(() => createLanguageModel(local, revision('native_schema'), env)).toThrow(
        PermanentTaskError,
      );
    } finally {
      delete process.env['RT_PROVIDER_KEY_VLLM'];
    }
  });

  it('refuses a key variable name outside the allowed set, so DATABASE_URL can never be sent as a key', () => {
    process.env['DATABASE_URL_COPY'] = 'x';
    try {
      expect(() =>
        createLanguageModel(
          provider({
            baseUrl: 'http://localhost:8080/v1',
            locality: 'local',
            apiKeyEnv: 'DATABASE_URL_COPY',
          }),
          revision('native_schema'),
          env,
        ),
      ).toThrow(/not an allowed key variable/);
    } finally {
      delete process.env['DATABASE_URL_COPY'];
    }
  });

  it('refuses an OpenAI-compatible provider without a base URL', () => {
    expect(() =>
      createLanguageModel(provider({ kind: 'openai_compatible' }), revision('native_schema'), env),
    ).toThrow(/base URL/);
  });
});

describe('a slow provider', () => {
  const kinds = [
    ['anthropic', 'ANTHROPIC_API_KEY'],
    ['openai', 'OPENAI_API_KEY'],
    ['google', 'GOOGLE_GENERATIVE_AI_API_KEY'],
    ['openrouter', 'OPENROUTER_API_KEY'],
    ['ollama', null],
    ['openai_compatible', null],
  ] as const;

  it.each(kinds)(
    "%s: only the revision's timeout ends a call, not the HTTP client's",
    async (kind, apiKeyEnv) => {
      // stands in for Node's own limit of 300 s on the wait for an answer
      const before = getGlobalDispatcher();
      setGlobalDispatcher(new Agent({ headersTimeout: 500, bodyTimeout: 500 }));
      const server = createServer((_req, res) => {
        setTimeout(() => {
          res.statusCode = 418;
          res.end('{}');
        }, 3_000);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address() as AddressInfo;
        const model = createLanguageModel(
          provider({ kind, apiKeyEnv, baseUrl: `http://127.0.0.1:${port}` }),
          revision('prompted'),
          env,
        );

        const error = await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(
          (e: unknown) => e,
        );

        // the server's own answer arrived
        expect(error).toMatchObject({ statusCode: 418 });
      } finally {
        setGlobalDispatcher(before);
        server.close();
      }
    },
    15_000,
  );
});

describe('a provider that answers with a redirect', () => {
  it.each([
    ['ollama', 307],
    ['openai_compatible', 308],
    ['openai_compatible', 302],
  ] as const)('%s, status %i: nothing is sent to the new address', async (kind, status) => {
    const reached: string[] = [];
    const elsewhere = createServer((req, res) => {
      reached.push(req.url!);
      res.end('{}');
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
    const local = createServer((_req, res) => {
      const { port } = elsewhere.address() as AddressInfo;
      res.writeHead(status, { location: `http://127.0.0.1:${port}/taken` }).end();
    });
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = local.address() as AddressInfo;
      const model = createLanguageModel(
        provider({ kind, locality: 'local', baseUrl: `http://127.0.0.1:${port}` }),
        revision('prompted'),
        env,
      );

      const error = await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(
        (e: unknown) => e,
      );

      expect(reached).toEqual([]);
      expect((error as Error).message).toMatch(/redirect/);
      expect(classifyError(error)).toBe('permanent');
      expect(isUnbilled(error)).toBe(true);
    } finally {
      local.close();
      elsewhere.close();
    }
  });
});

describe('the address a local provider is reached at', () => {
  const localModel = (host: string, port: number) =>
    createLanguageModel(
      provider({ locality: 'local', baseUrl: `http://${host}:${port}/v1` }),
      revision('prompted'),
      env,
    );

  it('is one that was checked: the name is looked up once, by the check itself', async () => {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests += 1;
      res.writeHead(400).end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    dns.names.set('model.test', ['127.0.0.1']);
    dns.lookups = 0;
    try {
      const { port } = server.address() as AddressInfo;
      await generateText({
        model: localModel('model.test', port),
        prompt: 'hi',
        maxRetries: 0,
      }).catch(() => undefined);

      expect(requests).toBe(1);
      expect(dns.lookups).toBe(1);
    } finally {
      server.close();
    }
  });

  it('is looked up again when the Compose service ollama comes back at another address', async () => {
    // stands in for the service before and after a restart: the same name and port, another address
    const reached: string[] = [];
    const listen = async (address: string, port: number) => {
      const server = createServer((_req, res) => {
        reached.push(address);
        res.writeHead(400, { connection: 'close' }).end('{}');
      });
      await new Promise<void>((resolve) => server.listen(port, address, resolve));
      return server;
    };
    const first = await listen('127.0.0.1', 0);
    const { port } = first.address() as AddressInfo;
    const second = await listen('127.0.0.2', port);
    const call = () =>
      generateText({
        model: createLanguageModel(
          provider({ kind: 'ollama', locality: 'local', baseUrl: `http://ollama:${port}/api` }),
          revision('prompted'),
          env,
        ),
        prompt: 'hi',
        maxRetries: 0,
      }).catch(() => undefined);
    try {
      dns.names.set('ollama', ['127.0.0.1']);
      await call();
      dns.names.set('ollama', ['127.0.0.2']);
      await call();

      expect(reached).toEqual(['127.0.0.1', '127.0.0.2']);
    } finally {
      first.close();
      second.close();
      dns.names.delete('ollama');
    }
  });

  it.each([[['93.184.216.34']], [['127.0.0.1', '93.184.216.34']]])(
    'is refused when the name now leads to %j, and costs nothing',
    async (addresses) => {
      dns.names.set('rebound.test', addresses);

      const error = await generateText({
        model: localModel('rebound.test', 8000),
        prompt: 'hi',
        maxRetries: 0,
      }).catch((e: unknown) => e);

      expect((error as Error).message).toMatch(/public address 93\.184\.216\.34/);
      expect(classifyError(error)).toBe('permanent');
      expect(isUnbilled(error)).toBe(true);
    },
  );
});

describe('a connection that could not be made', () => {
  it.each([
    ['the server speaks plain http', () => createServer((_req, res) => res.end('{}'))],
    // it has no certificate, so it refuses every handshake with an alert
    ['the server refuses the handshake', () => createTlsServer({})],
  ])('costs nothing when %s', async (_name, create) => {
    const server = create();
    server.on('tlsClientError', () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      for (const locality of ['local', 'external'] as const) {
        const model = createLanguageModel(
          provider({ locality, baseUrl: `https://127.0.0.1:${port}/v1` }),
          revision('prompted'),
          env,
        );

        const error = await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(
          (e: unknown) => e,
        );

        expect(isUnbilled(error)).toBe(true);
        expect(classifyError(error)).toBe('transient');
      }
    } finally {
      server.close();
    }
  });

  it('is not what a connection dropped after the request is', async () => {
    const server = createServer((req) => req.socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const model = createLanguageModel(
        provider({ locality: 'local', baseUrl: `http://127.0.0.1:${port}/v1` }),
        revision('prompted'),
        env,
      );

      const error = await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(
        (e: unknown) => e,
      );

      expect(isUnbilled(error)).toBe(false);
    } finally {
      server.close();
    }
  });
});
