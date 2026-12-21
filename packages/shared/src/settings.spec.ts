import { CreateProviderRequest, describeAwaitingReason, isAllowedKeyVar } from './settings.js';

describe('isAllowedKeyVar', () => {
  it.each(['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'RT_PROVIDER_KEY_LOCAL_VLLM'])(
    'allows %s',
    (name) => {
      expect(isAllowedKeyVar(name)).toBe(true);
    },
  );

  it.each(['DATABASE_URL', 'PATH', 'RT_PROVIDER_KEY_', 'rt_provider_key_x', 'RT_PROVIDER_KEY_a'])(
    'refuses %s',
    (name) => {
      expect(isAllowedKeyVar(name)).toBe(false);
    },
  );
});

describe('CreateProviderRequest', () => {
  const base = { name: 'p', kind: 'ollama', locality: 'local', baseUrl: 'http://127.0.0.1:11434' };

  it('refuses a request that carries a key value', () => {
    expect(CreateProviderRequest.safeParse({ ...base, apiKey: 'sk-1' }).success).toBe(false);
  });

  it('needs a base URL for an OpenAI-compatible provider', () => {
    const result = CreateProviderRequest.safeParse({
      ...base,
      kind: 'openai_compatible',
      baseUrl: null,
    });
    expect(result.success).toBe(false);
  });
});

describe('describeAwaitingReason', () => {
  it('words budget_missing the way the UI shows it', () => {
    expect(describeAwaitingReason({ kind: 'budget_missing', modelConfigId: 'm' }, 'Sonnet')).toBe(
      'Set a monthly budget for Sonnet (or set its prices to 0)',
    );
  });
});
