import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FETCH_SCRIPT, testRenderTools } from '../../test/support/render-tools.js';
import { RENDERER_VERSION } from './typst.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rt-fetch-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// the script with a `curl` of our own, which shows what it does when the network does something else
function fetchWith(curl: string, target = join(root, 'tools')) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'curl'), `#!/bin/sh\n${curl}\n`, { mode: 0o755 });
  const run = spawnSync('sh', [FETCH_SCRIPT, target], {
    env: { PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  return { status: run.status, errors: run.stderr };
}

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

it('refuses a download with another hash and leaves nothing of it behind', () => {
  // writes something else to whatever file -o names
  const { status, errors } = fetchWith(
    'while [ "$1" != "-o" ]; do shift; done; echo tampered > "$2"',
  );

  expect(status).not.toBe(0);
  expect(errors).toMatch(/sha256 of .* is not the pinned one/);
  expect(filesIn(join(root, 'tools'))).toEqual([]);
});

it('says clearly that it could not download', () => {
  const { status, errors } = fetchWith('exit 6');

  expect(status).not.toBe(0);
  expect(errors).toMatch(/could not download https:\/\//);
});

// Test files run beside each other, and one of them copies the folder of the tools: a fetch that writes there
// while it does, even a folder that it removes again, can break the copy (#95)
it('leaves the shared folder alone once the tests have started', () => {
  const shared = dirname(testRenderTools().typst);
  const before = statSync(shared, { bigint: true }).mtimeNs;

  testRenderTools();

  expect(statSync(shared, { bigint: true }).mtimeNs).toBe(before);
});

it('does nothing when everything is in place', () => {
  const target = join(root, 'tools');
  cpSync(dirname(testRenderTools().typst), target, { recursive: true });

  expect(fetchWith('echo "curl was called" >&2; exit 1', target)).toEqual({
    status: 0,
    errors: '',
  });
});

it('fetches the renderer version that templates are recorded with', () => {
  const version = execFileSync(testRenderTools().typst, ['--version'], { encoding: 'utf8' });

  expect(version.startsWith(`${RENDERER_VERSION} `)).toBe(true);
});

it('fetches again a file that was changed', () => {
  const target = join(root, 'tools');
  cpSync(dirname(testRenderTools().typst), target, { recursive: true });
  writeFileSync(join(target, 'fonts', 'EBGaramond-Bold.ttf'), 'broken');

  const { status, errors } = fetchWith('exit 6', target);

  expect(status).not.toBe(0);
  expect(errors).toContain('EBGaramond-Bold.ttf');
});
