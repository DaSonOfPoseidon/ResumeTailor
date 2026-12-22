import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import type { Env } from '../config/env.js';
import type { modelConfigRevision, modelProvider } from '../db/schema/models.js';
import { readProviderKey } from './api-key.js';
import {
  markNeverConnected,
  MissingApiKeyError,
  PermanentTaskError,
  PublicAddressError,
  RedirectRefusedError,
} from './errors.js';
import { lookupPrivate } from './locality.js';

export type ModelProviderRow = typeof modelProvider.$inferSelect;
export type ModelConfigRevisionRow = typeof modelConfigRevision.$inferSelect;

// Node's fetch gives up when the first byte of an answer takes 300 s, and a non-streaming call sends none
// until the model is done. Here only the revision's `timeoutMs` ends a call (the abort signal in run-task.ts).
const patient = { headersTimeout: 0, bodyTimeout: 0 };

function fetchThrough(dispatcher: Agent): typeof globalThis.fetch {
  return (async (input: string, init?: object) => {
    const response = await undiciFetch(input, { ...init, dispatcher, redirect: 'manual' }).catch(
      (error: unknown) => {
        // out of its "fetch failed" wrapper, which would pass for a network problem
        const cause = error instanceof Error ? error.cause : undefined;
        throw cause instanceof PublicAddressError ? cause : error;
      },
    );
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new RedirectRefusedError(response.status);
    }
    return response;
  }) as unknown as typeof globalThis.fetch;
}

// undici's connector, with its failures marked as such
function connectWith(options: buildConnector.BuildOptions): buildConnector.connector {
  const connect = buildConnector(options);
  return (target, callback) =>
    connect(target, (...result) => {
      if (result[0] === null) {
        callback(...result);
      } else {
        callback(markNeverConnected(result[0]), null);
      }
    });
}

const providerFetch = {
  external: fetchThrough(new Agent({ ...patient, connect: connectWith({}) })),
  local: fetchThrough(new Agent({ ...patient, connect: connectWith({ lookup: lookupPrivate }) })),
};

// The Ollama client wants the API root, which ends in /api; settings store the host URL
function ollamaBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
}

// The key is read from the environment variable the provider row names, never from a default
// variable the SDK would pick up on its own. A provider may have no key variable (a local server),
// unless `needsKey`; but one that names a variable must find it set: no key is never sent silently.
function readApiKey(provider: ModelProviderRow, env: Env, needsKey: boolean): string | undefined {
  const name = provider.apiKeyEnv;
  if (name === null) {
    if (needsKey) {
      throw new MissingApiKeyError(`Provider "${provider.name}" has no API key variable set`);
    }
    return undefined;
  }
  let key: string | undefined;
  try {
    key = readProviderKey(name, env);
  } catch (error) {
    throw new MissingApiKeyError(error instanceof Error ? error.message : String(error));
  }
  if (key === undefined) {
    throw new MissingApiKeyError(
      `The environment variable ${name} for provider "${provider.name}" is not set`,
    );
  }
  return key;
}

// Whether the prompt must carry the output schema, because the request won't: in prompted mode nothing
// sends it, and the OpenAI-compatible package drops it (asking for just "a JSON object") unless the server
// is marked as supporting native schemas.
export function needsSchemaInPrompt(
  provider: Pick<ModelProviderRow, 'kind'>,
  rev: Pick<ModelConfigRevisionRow, 'structuredOutputMode'>,
): boolean {
  return (
    rev.structuredOutputMode === 'prompted' ||
    (provider.kind === 'openai_compatible' && rev.structuredOutputMode !== 'native_schema')
  );
}

// The Ollama package sends the token limit and the generation settings where Ollama doesn't read them, and
// never says how long the context is, so Ollama would cut a long prompt to its small default without a
// word. These options are the ones Ollama does read.
export function ollamaOptions(
  rev: Pick<ModelConfigRevisionRow, 'contextTokens' | 'maxOutputTokens' | 'settings'>,
) {
  const { temperature, topP, seed } = rev.settings;
  return {
    options: {
      num_ctx: rev.contextTokens,
      num_predict: rev.maxOutputTokens,
      ...(temperature !== undefined && { temperature }),
      ...(topP !== undefined && { top_p: topP }),
      ...(seed !== undefined && { seed }),
    },
  };
}

// The only place a provider package is turned into a model
export function createLanguageModel(
  provider: ModelProviderRow,
  rev: ModelConfigRevisionRow,
  env: Env,
): LanguageModel {
  const baseURL = provider.baseUrl ?? undefined;
  const fetch = providerFetch[provider.locality];
  switch (provider.kind) {
    case 'anthropic':
      return createAnthropic({ apiKey: readApiKey(provider, env, true), baseURL, fetch })(
        rev.modelId,
      );
    case 'openai':
      return createOpenAI({ apiKey: readApiKey(provider, env, true), baseURL, fetch })(rev.modelId);
    case 'google':
      return createGoogle({ apiKey: readApiKey(provider, env, true), baseURL, fetch })(rev.modelId);
    case 'openrouter':
      return createOpenRouter({ apiKey: readApiKey(provider, env, true), baseURL, fetch }).chat(
        rev.modelId,
      );
    case 'ollama': {
      // Ollama itself has no keys, but a proxy in front of it may ask for one
      const apiKey = readApiKey(provider, env, false);
      return createOllama({
        baseURL: baseURL === undefined ? undefined : ollamaBaseUrl(baseURL),
        fetch,
        ...(apiKey !== undefined && { headers: { Authorization: `Bearer ${apiKey}` } }),
      })(rev.modelId);
    }
    case 'openai_compatible':
      if (baseURL === undefined) {
        throw new PermanentTaskError(`Provider "${provider.name}" needs a base URL`);
      }
      return createOpenAICompatible({
        name: provider.name,
        baseURL,
        fetch,
        apiKey: readApiKey(provider, env, false),
        supportsStructuredOutputs: rev.structuredOutputMode === 'native_schema',
      })(rev.modelId);
  }
}
