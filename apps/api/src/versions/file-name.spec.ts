import { disposition } from './file-name.js';

const names = (name: string) => {
  const [, ascii, encoded] = /^attachment; filename="([^"]*)"; filename\*=UTF-8''(.*)$/.exec(
    disposition(name),
  )!;
  return { ascii, full: decodeURIComponent(encoded!), encoded };
};

describe('the name that a download is saved under', () => {
  it('is the name on the resume', () => {
    expect(disposition('Robin Sample')).toBe(
      `attachment; filename="Robin_Sample_Resume.pdf"; filename*=UTF-8''Robin_Sample_Resume.pdf`,
    );
  });

  it('keeps quotes, line breaks, slashes and dots out', () => {
    expect(names('Robin "R/o\\b"\r\n../Sample; Jr.')).toMatchObject({
      ascii: 'Robin_R_o_b_Sample_Jr_Resume.pdf',
      full: 'Robin_R_o_b_Sample_Jr_Resume.pdf',
    });
  });

  it('gives the plain name without its accents, and the full one as it is', () => {
    expect(names('Zoë Bjørn-Ångström')).toMatchObject({
      ascii: 'Zoe_Bjrn-Angstrom_Resume.pdf',
      full: 'Zoë_Bjørn-Ångström_Resume.pdf',
    });
  });

  it('has a plain name when the name is in no Latin letters', () => {
    const { ascii, full, encoded } = names('김 하늘');
    expect(ascii).toBe('Resume.pdf');
    expect(full).toBe('김_하늘_Resume.pdf');
    expect(encoded).toMatch(/^[\x21-\x7e]+$/);
  });

  it('is only "Resume" for a name of no letters', () => {
    expect(names('- " -')).toMatchObject({ ascii: 'Resume.pdf', full: 'Resume.pdf' });
  });

  it('cuts a long name between characters, not through one', () => {
    // each of these takes two places of a string
    const { ascii, full } = names('𠀋'.repeat(200));
    expect(ascii).toBe('Resume.pdf');
    expect(full).toBe(`${'𠀋'.repeat(100)}_Resume.pdf`);
  });
});
