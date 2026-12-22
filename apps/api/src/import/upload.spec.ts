import { docx, pdf, RESUME_LINES, zip } from '../../test/support/documents.js';
import { extractText, runLimited, UnreadableFileError } from './upload.js';

const refusal = async (file: Buffer) => {
  try {
    const { text } = await extractText(file);
    return `accepted: ${text.slice(0, 40)}`;
  } catch (error) {
    return error instanceof UnreadableFileError ? error.message : `crashed: ${String(error)}`;
  }
};

describe('extractText', () => {
  it('reads a DOCX, line by line', async () => {
    const { kind, text, pageCount } = await extractText(docx(RESUME_LINES));
    expect([kind, pageCount]).toEqual(['docx', null]);
    expect(text).toContain('Robin Sample\n');
    expect(text).toContain('Cut page load time by 30% for the store with TypeScript');
  });

  it('reads a PDF and counts its pages', async () => {
    const { kind, text, pageCount } = await extractText(
      pdf([RESUME_LINES, ['Second page of the resume']]),
    );
    expect([kind, pageCount]).toEqual(['pdf', 2]);
    expect(text).toContain('robin.sample@example.org | (217) 555-0142');
    expect(text).toContain('Second page of the resume');
    expect(text).not.toContain('\f');
  });

  it('goes by the content of the file', async () => {
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(500)]);
    expect(await refusal(png)).toBe('Upload a PDF or a Word document (.docx)');
    expect(await refusal(Buffer.alloc(0))).toBe('Upload a PDF or a Word document (.docx)');
  });

  it.each([
    ['a PDF that holds only an image', pdf([[]]), /no readable text/],
    ['a DOCX without text', docx(['']), /no readable text/],
    ['a damaged PDF', Buffer.from('%PDF-1.4\ngarbage'), /could not be read/],
    [
      'a zip that is no Word document',
      zip([{ name: 'a.txt', data: 'hello' }]),
      /could not be read/,
    ],
    ['a cut-off DOCX', docx(RESUME_LINES).subarray(0, 300), /could not be read/],
    ['a PDF with too many pages', pdf(Array.from({ length: 21 }, () => ['page'])), /too long/],
    ['a DOCX with too much text', docx(['word '.repeat(30_000)]), /too long/],
  ])('refuses %s', async (_, file, message) => {
    expect(await refusal(file)).toMatch(message);
  });

  describe('zip bombs', () => {
    const zeros = Buffer.alloc(60 * 1024 * 1024);
    it.each([
      ['unpacks to more than 50 MB', [{ name: 'word/media/a.bin', data: zeros }]],
      ['claims a smaller size than it has', [{ name: 'a.bin', data: zeros, claimedSize: 1000 }]],
      [
        'has more than 1,000 entries',
        Array.from({ length: 1001 }, (_, i) => ({ name: `word/${i}.xml`, data: '' })),
      ],
    ])('refuses a DOCX that %s', async (_, extra) => {
      expect(await refusal(docx(RESUME_LINES, extra))).toMatch(/too large|could not be read/);
    });
  });
});

describe('runLimited', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('kills a parser that hangs', async () => {
    let pid = 0;
    const started = Date.now();
    const run = runLimited('sleep', ['60'], Buffer.from('x'), {
      timeoutMs: 300,
      onSpawn: (id) => {
        pid = id;
      },
    });
    await expect(run).rejects.toThrow(/took too long/);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });

  it('stops a parser that takes too much memory or prints too much', async () => {
    const node = (code: string) =>
      runLimited(process.execPath, ['-e', code], Buffer.alloc(0), { timeoutMs: 10_000 });
    await expect(
      node('const a=[];for(let i=0;i<60;i++)a.push(Buffer.alloc(8<<20,1));console.log(a.length)'),
    ).rejects.toThrow(UnreadableFileError);
    await expect(
      node("for(let i=0;i<8;i++)process.stdout.write('x'.repeat(1<<20))"),
    ).rejects.toThrow(/too long/);
  });

  it("does not hand the app's secrets to a parser", async () => {
    process.env.RT_PROVIDER_KEY_PROBE = 'secret-value';
    try {
      const output = await runLimited(
        process.execPath,
        ['-e', 'console.log(JSON.stringify(process.env))'],
        Buffer.alloc(0),
        { timeoutMs: 10_000 },
      );
      expect(output).not.toContain('secret-value');
    } finally {
      delete process.env.RT_PROVIDER_KEY_PROBE;
    }
  });
});
