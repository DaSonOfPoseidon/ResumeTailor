// Run by upload.ts as a process of its own: reads a DOCX on stdin and prints {text} or {refused} as JSON.
// Node runs this file as it is in tests, so it can use no TypeScript that needs compiling and no local imports.
import { DOMParser, onErrorStopParsing, type Element, type Node } from '@xmldom/xmldom';
import yauzl from 'yauzl';

const MAX_ENTRIES = 1_000;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
const OFFICE_DOCUMENT = /\/officeDocument$/;
const HEADER = /^word\/header\d*\.xml$/;

// The XML parts of the document by name, or null if it is over a limit. This is the only reader of the
// archive, so nothing is unpacked that wasn't counted. yauzl stops an entry that is larger than it claims.
async function readParts(file: Buffer): Promise<Map<string, string> | null> {
  const archive = await yauzl.fromBufferPromise(file);
  if (archive.entryCount > MAX_ENTRIES) {
    return null;
  }
  const parts = new Map<string, string>();
  let total = 0;
  for await (const entry of archive.eachEntry()) {
    total += entry.uncompressedSize;
    if (total > MAX_UNPACKED_BYTES) {
      return null;
    }
    if (/\.(xml|rels)$/.test(entry.fileName)) {
      const chunks: Buffer[] = [];
      for await (const chunk of await archive.openReadStreamPromise(entry)) {
        chunks.push(chunk as Buffer);
      }
      parts.set(
        entry.fileName,
        Buffer.concat(chunks)
          .toString('utf8')
          .replace(/^\ufeff/, ''),
      );
    }
  }
  return parts;
}

function parse(xml: string | undefined): Element {
  if (xml === undefined) {
    throw new Error('A part of the document is missing');
  }
  const root = new DOMParser({ onError: onErrorStopParsing, locator: false }).parseFromString(
    xml,
    'text/xml',
  ).documentElement;
  if (!root) {
    throw new Error('A part of the document is empty');
  }
  return root;
}

// The main part is usually word/document.xml, but the package says which it is
function mainPart(parts: Map<string, string>): string {
  const relations = parse(parts.get('_rels/.rels')).getElementsByTagName('Relationship');
  for (const relation of Array.from(relations)) {
    if (OFFICE_DOCUMENT.test(relation.getAttribute('Type') ?? '')) {
      return (relation.getAttribute('Target') ?? '').replace(/^\//, '');
    }
  }
  throw new Error('The package has no document');
}

// Adds the text of a part. Whatever Word shows on a line of its own ends up on one: text that is glued to
// its neighbour could hide an email or phone number from the redaction.
function collect(node: Node, out: string[]): void {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    switch ((child as Element).localName) {
      case 't':
        out.push(child.textContent ?? '');
        break;
      case 'tab':
      case 'ptab':
        out.push('\t');
        break;
      case 'br':
      case 'cr':
        out.push('\n');
        break;
      case 'noBreakHyphen':
        out.push('-');
        break;
      case 'p':
        // a text box is a paragraph inside a paragraph
        out.push(out.at(-1)?.endsWith('\n') === false ? '\n' : '');
        collect(child, out);
        out.push('\n');
        break;
      // tab stops, deleted and moved text, and the copy of a text box for old versions of Word
      case 'pPr':
      case 'del':
      case 'moveFrom':
      case 'Fallback':
        break;
      default:
        collect(child, out);
    }
  }
}

function textOf(parts: Map<string, string>): string {
  const headers = [...parts.keys()].filter((name) => HEADER.test(name)).sort();
  const texts = [...headers, mainPart(parts)].map((name) => {
    const out: string[] = [];
    collect(parse(parts.get(name)), out);
    return out.join('');
  });
  // the first page often has a header of its own with the same text
  return [...new Set(texts)].join('');
}

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk as Buffer);
}
let result: { text: string } | { refused?: string };
try {
  const parts = await readParts(Buffer.concat(chunks));
  result =
    parts === null ? { refused: 'This file is too large once unpacked' } : { text: textOf(parts) };
} catch {
  // damaged, encrypted or no Word document: upload.ts has the message
  result = {};
}
process.stdout.write(JSON.stringify(result));
