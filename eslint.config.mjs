import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/.angular/**', '**/coverage/**', 'docs/**'] },
  {
    files: ['**/*.{ts,mjs}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  {
    // plain Node scripts: TypeScript doesn't check these names there
    files: ['ops/**/*.mjs'],
    languageOptions: {
      globals: { Buffer: 'readonly', URL: 'readonly', console: 'readonly', process: 'readonly' },
    },
  },
  {
    // Only apps/api/src/llm/ may import the AI SDK's provider packages (runTask is the single entry point)
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/llm/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@ai-sdk/*', '@openrouter/ai-sdk-provider', 'ollama-ai-provider-v2'],
              message:
                'Provider packages may only be imported under apps/api/src/llm/. Use runTask.',
            },
          ],
        },
      ],
    },
  },
);
