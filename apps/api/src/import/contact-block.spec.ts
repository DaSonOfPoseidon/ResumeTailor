import { RESUME_LINES } from '../../test/support/documents.js';
import { detectContact } from './contact-block.js';

describe('detectContact', () => {
  it('finds the details at the top of a resume', () => {
    expect(detectContact(RESUME_LINES.join('\n'))).toEqual({
      name: 'Robin Sample',
      emails: ['robin.sample@example.org'],
      phones: ['(217) 555-0142'],
      addressLines: ['12 Example Street, Springfield, IL 62701'],
      urls: ['linkedin.com/in/robin-sample'],
    });
  });

  it('takes the city from a line it shares with other details', () => {
    const found = detectContact(
      'RESUME\nJosé Example-Núñez, PhD\nSpringfield, IL • jose@example.org • https://example.org/jose',
    );
    expect(found).toEqual({
      name: 'José Example-Núñez, PhD',
      emails: ['jose@example.org'],
      phones: [],
      addressLines: ['Springfield, IL'],
      urls: ['https://example.org/jose'],
    });
  });

  it('guesses no name from a heading or a sentence, and no phone from years', () => {
    const found = detectContact(
      'Senior engineer with 10 years of experience in web apps\n2015 - 2019',
    );
    expect(found).toEqual({ emails: [], phones: [], addressLines: [], urls: [] });
  });

  it.each([
    ['Robin Sample, RN', []],
    // a state's letters too, but the first line is the name
    ['Robin Sample, MD', ['Springfield, MA']],
  ])('takes the credentials in "%s" for no address', (first, addressLines) => {
    const place = addressLines[0] ?? 'Nurse';
    expect(detectContact(`Resume\n${first}\n${place}`)).toMatchObject({
      name: first,
      addressLines,
    });
  });

  it.each([
    'Toronto, ON',
    'Toronto, ON M5V 2T6',
    'London, UK',
    'London, England, UK',
    'Springfield, Greene County, IL 62701',
  ])('finds the place "%s"', (place) => {
    expect(detectContact(`Robin Sample\n${place}`).addressLines).toEqual([place]);
  });

  it('takes no skills for an address or a link', () => {
    const found = detectContact(
      'Robin Sample\nPython, Go, ML\nSenior developer: ASP.NET and Socket.io\nRobinSample.dev, example.net',
    );
    expect(found).toMatchObject({
      name: 'Robin Sample',
      addressLines: [],
      urls: ['RobinSample.dev', 'example.net'],
    });
  });

  it('looks for the address only at the top', () => {
    const text = `${'Robin Sample\n'}${'line of text\n'.repeat(30)}Moved the office to Springfield, IL 62701`;
    expect(detectContact(text).addressLines).toEqual([]);
  });

  it('takes no long time over a long line', () => {
    const started = Date.now();
    detectContact(`${'a.'.repeat(50_000)}\n${'1 '.repeat(50_000)}`);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
