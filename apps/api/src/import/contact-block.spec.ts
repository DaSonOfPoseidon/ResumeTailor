import { RESUME_LINES } from '../../test/support/documents.js';
import { isStorable } from '../db/storable.js';
import { detectContact, withScheme } from './contact-block.js';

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
    ['Robin Sample, RN\nRegistered Nurse', 'Robin Sample, RN', []],
    // a state's letters too, so it is offered as both
    [
      'Robin Sample, MD\nSpringfield, MA',
      'Robin Sample, MD',
      ['Robin Sample, MD', 'Springfield, MA'],
    ],
    ['Springfield, IL\nRobin Sample', 'Robin Sample', ['Springfield, IL']],
    ['Silver Spring, MD\nRobin Sample', 'Robin Sample', ['Silver Spring, MD']],
    ['Robin Sample, PT\nPhysical Therapist', 'Robin Sample, PT', []],
    ['Des Moines, IA\nRobin Sample', 'Robin Sample', ['Des Moines, IA']],
    [
      '12 Example Street, Springfield, IL\nRobin Sample',
      'Robin Sample',
      ['12 Example Street, Springfield, IL'],
    ],
  ])('tells the name from the place in "%s"', (top, name, addressLines) => {
    expect(detectContact(`Resume\n${top}`)).toMatchObject({ name, addressLines });
  });

  it.each([
    'Toronto, ON',
    'Toronto, ON M5V 2T6',
    'London, UK',
    'London, England, UK',
    'Sydney, New South Wales, AU',
    'Melbourne, Victoria, AU',
    'Auckland, Auckland, NZ',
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

  // their letters are country codes too, so those countries are left out
  it.each([
    'Java, SQL, AI',
    'Docker, Git, CI',
    'MBA, CPA, JD',
    'MPH, DPT, PT',
    'Windows, Linux, IT',
    'Photoshop, Premiere, AE',
    'Java, Python, SE',
    'React, Node, BE',
    'JavaScript, TypeScript, ES',
    'HTML, CSS, IE',
    'MBA, CSM, SA',
  ])('takes "%s" for no address', (line) => {
    expect(detectContact(`Robin Sample\n${line}`).addressLines).toEqual([]);
  });

  it('cuts a long line without leaving half a character', () => {
    for (const pad of ['', 'a']) {
      const found = detectContact(`12 Example Street ${pad}${'😀'.repeat(300)}`);
      expect(found.addressLines).toHaveLength(1);
      expect(isStorable(found.addressLines!.join())).toBe(true);
    }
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

describe('withScheme', () => {
  it.each([
    'example.org/me',
    'linkedin.com/in/robin-sample',
    'github.com/rsample',
    'www.example.org',
    'RobinSample.dev',
    'robin.example/portfolio?tab=1',
    'medium.com/@rsample',
  ])('takes "%s" for a web address', (link) => {
    expect(withScheme(link)).toBe(`https://${link}`);
  });

  it.each([
    'https://example.org/me',
    'HTTP://example.org',
    'robin@example.org',
    'robin.sample@example.org/me',
    'mailto:robin@example.org',
    'example',
    'example/me',
    'robin.sample',
    'example.org and more',
    'see example.org',
    '217.555.0142',
  ])('leaves "%s" as it is', (link) => {
    expect(withScheme(link)).toBe(link);
  });

  // the field takes 500 characters, and the record is read back through that limit
  it('adds nothing that no longer fits', () => {
    const link = `example.org/${'a'.repeat(480)}`;
    expect(withScheme(link)).toBe(`https://${link}`);
    expect(withScheme(`${link}a`)).toBe(`${link}a`);
  });
});
