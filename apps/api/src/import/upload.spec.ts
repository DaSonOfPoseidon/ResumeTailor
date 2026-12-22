import { docx, docxHeader, docxOf, pdf, RESUME_LINES, zip } from '../../test/support/documents.js';
import { extractText, runLimited, tidy, UnreadableFileError } from './upload.js';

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

  it('keeps apart what Word shows on lines of its own', async () => {
    const run = (content: string) => `<w:r>${content}</w:r>`;
    const { text } = await extractText(
      docxOf(
        `<w:p>${run('<w:t>robin@example.org</w:t><w:br/><w:t>217 555 0142</w:t><w:cr/><w:t>next</w:t>')}</w:p>` +
          `<w:tbl><w:tr><w:tc><w:p>${run('<w:t>cell one</w:t>')}</w:p></w:tc><w:tc><w:p>${run('<w:t>cell two</w:t>')}</w:p></w:tc></w:tr></w:tbl>` +
          `<w:p>${run('<w:t>left</w:t><w:tab/><w:t>right</w:t>')}${run('<w:t xml:space="preserve"> half</w:t>')}${run('<w:t>way</w:t>')}</w:p>`,
      ),
    );
    expect(text.split('\n')).toEqual([
      'robin@example.org',
      '217 555 0142',
      'next',
      'cell one',
      'cell two',
      'left\tright halfway',
    ]);
  });

  it('reads page headers, and skips what is deleted or there twice', async () => {
    const { text } = await extractText(
      docxOf(
        '<w:p><w:del><w:r><w:t>struck</w:t><w:delText>gone</w:delText></w:r></w:del><w:r><w:t>Experience at Example Works</w:t></w:r></w:p>' +
          '<w:p><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice><w:r><w:t>box</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>box</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>',
        [docxHeader(['Robin Sample'])],
      ),
    );
    expect(text).toBe('Robin Sample\nExperience at Example Works\nbox');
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
      [
        'claims a smaller size than it has',
        [{ name: 'word/header1.xml', data: zeros, claimedSize: 1000 }],
      ],
      [
        'has more than 1,000 entries',
        Array.from({ length: 1001 }, (_, i) => ({ name: `word/${i}.xml`, data: '' })),
      ],
    ])('refuses a DOCX that %s', async (_, extra) => {
      expect(await refusal(docx(RESUME_LINES, extra))).toMatch(/too large|could not be read/);
    });
  });
});

it('cleans up a text with long blank runs in no time', () => {
  // each would take minutes with a pattern that tries every start
  const text = `a${' '.repeat(3_000_000)}b \t\n\n\n\n${'\n'.repeat(1_000_000)}c\r\nd\f`;
  const started = Date.now();
  expect(tidy(text)).toBe(`a${' '.repeat(3_000_000)}b\n\nc\nd`);
  expect(Date.now() - started).toBeLessThan(1_000);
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

  it('says so too when the DOCX reader itself does not load', async () => {
    const run = runLimited(process.execPath, ['/no/such/extract-child.js'], Buffer.alloc(0), {
      brokenExits: [1],
    });
    await expect(run).rejects.toThrow(/is not installed/);
  });

  it('says that the installation is broken when the parser is missing', async () => {
    const run = runLimited('no-such-parser', [], Buffer.alloc(0));
    await expect(run).rejects.toThrow(/no-such-parser is not installed/);
    await expect(run).rejects.not.toBeInstanceOf(UnreadableFileError);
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
