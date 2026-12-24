import { assertLocality, assertLocalityAtCall } from './locality.js';

const resolveTo =
  (...addresses: string[]) =>
  async () =>
    addresses;

describe('assertLocality', () => {
  it('rejects local provider whose host resolves to a public IP', async () => {
    await expect(
      assertLocality(
        { locality: 'local', baseUrl: 'http://evil.example' },
        resolveTo('93.184.216.34'),
      ),
    ).rejects.toThrow(/public/);
  });

  it('accepts host.docker.internal -> 172.17.0.1 and localhost -> 127.0.0.1', async () => {
    await expect(
      assertLocality(
        { locality: 'local', baseUrl: 'http://host.docker.internal:11434' },
        resolveTo('172.17.0.1'),
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertLocality(
        { locality: 'local', baseUrl: 'http://localhost:11434' },
        resolveTo('127.0.0.1'),
      ),
    ).resolves.toBeUndefined();
  });

  it('counts the Compose service ollama as local, also at another address after a restart', async () => {
    const provider = {
      kind: 'ollama',
      locality: 'local',
      baseUrl: 'http://ollama:11434/api',
    } as const;
    const asked: string[] = [];
    let address = '172.18.0.3';
    const resolve = async (host: string) => {
      asked.push(host);
      return [address];
    };

    await assertLocalityAtCall(provider, resolve, 0);
    address = '172.18.0.7';
    // past the minute for which a pass is remembered
    await assertLocalityAtCall(provider, resolve, 61_000);

    expect(asked).toEqual(['ollama', 'ollama']);
  });

  it('rejects when any resolved address is public (mixed answers)', async () => {
    await expect(
      assertLocality(
        { locality: 'local', baseUrl: 'http://mixed.example' },
        resolveTo('10.0.0.5', '93.184.216.34'),
      ),
    ).rejects.toThrow();
  });

  it('checks IP literals without resolving them, including IPv6 and IPv4-mapped forms', async () => {
    const neverResolve = async () => {
      throw new Error('must not resolve');
    };
    await expect(
      assertLocality({ locality: 'local', baseUrl: 'http://[::1]:11434' }, neverResolve),
    ).resolves.toBeUndefined();
    await expect(
      assertLocality({ locality: 'local', baseUrl: 'http://192.168.1.20:11434' }, neverResolve),
    ).resolves.toBeUndefined();
    await expect(
      assertLocality({ locality: 'local', baseUrl: 'http://[::ffff:8.8.8.8]' }, neverResolve),
    ).rejects.toThrow();
    await expect(
      assertLocality({ locality: 'local', baseUrl: 'http://8.8.8.8' }, neverResolve),
    ).rejects.toThrow();
  });

  it('treats NAT64, 6to4 and Teredo addresses as public, however they are written', async () => {
    const neverResolve = async () => {
      throw new Error('must not resolve');
    };
    for (const host of [
      // NAT64 well-known prefix (RFC 6052) and local-use prefix (RFC 8215)
      '[64:ff9b::808:808]',
      '[64:ff9b::c0a8:114]',
      '[64:ff9b:1::808:808]',
      // 6to4
      '[2002:808:808::1]',
      '[2002:c0a8:114::1]',
      // Teredo
      '[2001:0:4136:e378:8000:63bf:3fff:fdd2]',
    ]) {
      await expect(
        assertLocality({ locality: 'local', baseUrl: `http://${host}:11434` }, neverResolve),
      ).rejects.toThrow(/public/);
    }
  });

  it('also refuses those ranges when a name resolves to them', async () => {
    await expect(
      assertLocality(
        { locality: 'local', baseUrl: 'http://wrapped.example' },
        resolveTo('10.0.0.5', '64:ff9b::808:808'),
      ),
    ).rejects.toThrow(/public/);
  });

  it('rejects a local provider with no base URL or one that does not resolve', async () => {
    await expect(assertLocality({ locality: 'local', baseUrl: null })).rejects.toThrow(/base URL/);
    await expect(
      assertLocality({ locality: 'local', baseUrl: 'http://nowhere.example' }, resolveTo()),
    ).rejects.toThrow(/did not resolve/);
  });

  it('accepts a local ollama provider with no base URL: it uses the default on this machine', async () => {
    await expect(
      assertLocality({ kind: 'ollama', locality: 'local', baseUrl: null }),
    ).resolves.toBeUndefined();
    await expect(
      assertLocality({ kind: 'openai', locality: 'local', baseUrl: null }),
    ).rejects.toThrow(/base URL/);
  });

  it('a remembered pass for one kind of provider does not cover another', async () => {
    await assertLocalityAtCall({ kind: 'ollama', locality: 'local', baseUrl: null });
    await expect(
      assertLocalityAtCall({ kind: 'openai', locality: 'local', baseUrl: null }),
    ).rejects.toThrow(/base URL/);
  });

  it('always allows an external provider', async () => {
    await expect(assertLocality({ locality: 'external', baseUrl: null })).resolves.toBeUndefined();
  });
});
