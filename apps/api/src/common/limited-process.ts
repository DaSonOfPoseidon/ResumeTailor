import { spawn } from 'node:child_process';

export type LimitedProcessOptions = {
  input?: Buffer;
  cwd?: string;
  timeoutMs: number;
  memoryBytes: number;
  // of stdout; more than this kills the program
  maxOutputBytes: number;
  // of each file it writes; the system stops the program at more
  maxFileBytes?: number;
  // how much of stderr is kept: by default none is read
  maxErrorBytes?: number;
  signal?: AbortSignal;
  onSpawn?: (pid: number) => void;
};

export type LimitedResult = { code: number | null; stdout: Buffer; stderr: string };

export class ProcessLimitError extends Error {
  constructor(readonly limit: 'time' | 'output' | 'aborted') {
    super(`The program was stopped: ${limit}`);
    this.name = 'ProcessLimitError';
  }
}

// how prlimit exits when it can't start the command
export const NOT_STARTED = [126, 127];

// Runs a program that works on untrusted input, with limits on its time, memory and output, and without the
// app's environment, which holds the keys.
export async function runProcess(
  command: string,
  args: string[],
  {
    input,
    cwd = '/',
    timeoutMs,
    memoryBytes,
    maxOutputBytes,
    maxFileBytes,
    maxErrorBytes = 0,
    signal,
    onSpawn,
  }: LimitedProcessOptions,
): Promise<LimitedResult> {
  signal?.throwIfAborted();
  // --data and not --as: Node reserves far more address space than it uses
  const limits = [
    `--data=${memoryBytes}`,
    `--cpu=${Math.ceil(timeoutMs / 1000)}`,
    '--core=0',
    ...(maxFileBytes === undefined ? [] : [`--fsize=${maxFileBytes}`]),
  ];
  // prlimit replaces itself with the command, so a kill reaches the program
  const child = spawn('prlimit', [...limits, '--', command, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', maxErrorBytes > 0 ? 'pipe' : 'ignore'],
  });
  let failure: ProcessLimitError | undefined;
  const stop = (limit: ProcessLimitError['limit']) => {
    failure ??= new ProcessLimitError(limit);
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => stop('time'), timeoutMs);
  const abort = () => stop('aborted');
  signal?.addEventListener('abort', abort, { once: true });
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout!.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > maxOutputBytes) {
      stop('output');
    } else {
      chunks.push(chunk);
    }
  });
  let errors = Buffer.alloc(0);
  // read to the end, so that a program that prints a lot is not held up
  child.stderr?.on('data', (chunk: Buffer) => {
    errors = Buffer.concat([errors, chunk.subarray(0, maxErrorBytes - errors.length)]);
  });
  // a program that ends early closes its stdin; its exit code says what happened
  child.stdin!.on('error', () => undefined);
  child.stdin!.end(input);
  if (child.pid !== undefined) {
    onSpawn?.(child.pid);
  }
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    if (failure !== undefined) {
      throw failure;
    }
    return { code, stdout: Buffer.concat(chunks), stderr: errors.toString('utf8') };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
