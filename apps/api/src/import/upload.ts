import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_STARTED, ProcessLimitError, runProcess } from '../common/limited-process.js';
import { Slots } from '../llm/slots.js';
import { storableText } from '../db/storable.js';

export type DocumentKind = 'pdf' | 'docx';
export type ExtractedText = { kind: DocumentKind; text: string; pageCount: number | null };

export const MIME: Record<DocumentKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const TIMEOUT_MS = 20_000;
const MEMORY_BYTES = 256 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_TEXT = 100_000;
// more than MAX_TEXT can take in UTF-8, with room for blank lines
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
// a scan can hold a stray character or two
const MIN_LETTERS = 20;

// The file can't be used. The message is for the user.
export class UnreadableFileError extends Error {
  constructor(message = 'This file could not be read. It may be damaged or password-protected.') {
    super(message);
    this.name = 'UnreadableFileError';
  }
}

const TOO_LONG = `This file is too long: a resume can have ${MAX_PAGES} pages and ${MAX_TEXT} characters`;

// By its first bytes, whatever its name or type says
export function detectKind(file: Buffer): DocumentKind | null {
  if (file.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'pdf';
  }
  return file.subarray(0, 4).toString('latin1') === 'PK\x03\x04' ? 'docx' : null;
}

export type LimitedOptions = {
  timeoutMs?: number;
  onSpawn?: (pid: number) => void;
  // exit codes that mean the parser itself could not run, whatever the file
  brokenExits?: number[];
};

// Runs a parser on an untrusted file: as a process of its own, with limits on its time, memory and output,
// and without the app's environment. The file goes in on stdin.
export async function runLimited(
  command: string,
  args: string[],
  input: Buffer,
  { timeoutMs = TIMEOUT_MS, onSpawn, brokenExits = [] }: LimitedOptions = {},
): Promise<string> {
  const { code, stdout } = await runProcess(command, args, {
    input,
    timeoutMs,
    memoryBytes: MEMORY_BYTES,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    onSpawn,
  }).catch((error: unknown) => {
    if (error instanceof ProcessLimitError) {
      throw new UnreadableFileError(
        error.limit === 'output' ? TOO_LONG : 'Reading this file took too long',
      );
    }
    throw error;
  });
  if (code !== null && [...NOT_STARTED, ...brokenExits].includes(code)) {
    // a broken installation, not a bad file
    throw new Error(`${command} is not installed`);
  }
  if (code !== 0) {
    throw new UnreadableFileError();
  }
  return stdout.toString('utf8');
}

// No trailing blanks and no more than one empty line in a row. Line by line, because a pattern for blanks at the
// end of a line takes quadratic time on a long run of them in the middle of one.
export function tidy(text: string): string {
  return storableText(text)
    .replace(/\r\n?|\f/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// extract-child.ts in development and tests, extract-child.js in the build
const CHILD = fileURLToPath(
  new URL(`./extract-child${extname(import.meta.filename)}`, import.meta.url),
);

// Two files at a time, or a few uploads could use up the container's memory
const slots = new Slots();

export async function extractText(file: Buffer): Promise<ExtractedText> {
  const kind = detectKind(file);
  if (kind === null) {
    throw new UnreadableFileError('Upload a PDF or a Word document (.docx)');
  }
  const leave = await slots.acquire('extract', 2);
  let output: string;
  try {
    output =
      kind === 'pdf'
        ? // one page more than allowed, to see that there are too many
          await runLimited('pdftotext', ['-enc', 'UTF-8', '-l', `${MAX_PAGES + 1}`, '-', '-'], file)
        : await runLimited(process.execPath, ['--max-old-space-size=160', CHILD], file, {
            // it reports a bad file itself, so Node's exit code 1 is an error in loading it
            brokenExits: [1],
          });
  } finally {
    leave();
  }
  if (kind === 'docx') {
    const result = JSON.parse(output) as { text?: string; refused?: string };
    if (result.text === undefined) {
      throw new UnreadableFileError(result.refused);
    }
    output = result.text;
  }
  // pdftotext ends every page with a form feed
  const pageCount = kind === 'pdf' ? output.split('\f').length - 1 : null;
  const text = tidy(output);
  if ((pageCount ?? 0) > MAX_PAGES || text.length > MAX_TEXT) {
    throw new UnreadableFileError(TOO_LONG);
  }
  if ((text.match(/\p{L}/gu) ?? []).length < MIN_LETTERS) {
    throw new UnreadableFileError(
      'This file has no readable text. If it is a scan, upload the original document.',
    );
  }
  return { kind, text, pageCount };
}
