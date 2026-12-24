import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { renderTools, type RenderTools } from '../../src/render/typst.js';

export const REPO = join(import.meta.dirname, '..', '..', '..', '..');
export const FETCH_SCRIPT = join(REPO, 'ops', 'fetch-render-tools.sh');
// gitignored: the script does nothing once everything is in it
const CACHE = join(REPO, '.cache', 'render-tools');

// The pinned Typst binary and fonts. It throws when they can't be fetched, so a test never runs without them.
export function testRenderTools(): RenderTools {
  execFileSync('sh', [FETCH_SCRIPT, CACHE], { stdio: ['ignore', 'ignore', 'inherit'] });
  return renderTools(CACHE);
}
