import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { renderTools, type RenderTools } from '../../src/render/typst.js';

export const REPO = join(import.meta.dirname, '..', '..', '..', '..');
export const FETCH_SCRIPT = join(REPO, 'ops', 'fetch-render-tools.sh');
// gitignored: the script downloads nothing once everything is in it
const CACHE = join(REPO, '.cache', 'render-tools');

// Once, before any test file starts (global-setup.ts). The script makes a folder of its own in the cache even
// when nothing is missing, so a test file must not run it while another one reads the cache. It throws when the
// tools can't be fetched, so a test never runs without them.
export function fetchRenderTools(): void {
  execFileSync('sh', [FETCH_SCRIPT, CACHE], { stdio: ['ignore', 'ignore', 'inherit'] });
}

// The pinned Typst binary and fonts
export function testRenderTools(): RenderTools {
  return renderTools(CACHE);
}
