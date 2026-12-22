// Run by upload.ts as a process of its own: reads a DOCX on stdin and prints {text} or {refused} as JSON.
// Node runs this file as it is in tests, so it can use no TypeScript that needs compiling and no local imports.
import mammoth from 'mammoth';
import yauzl from 'yauzl';

const MAX_ENTRIES = 1_000;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;

// Whether the archive stays within the limits once unpacked. yauzl stops an entry that is larger than
// it claims.
async function fits(file: Buffer): Promise<boolean> {
  const archive = await yauzl.fromBufferPromise(file);
  if (archive.entryCount > MAX_ENTRIES) {
    return false;
  }
  let total = 0;
  for await (const entry of archive.eachEntry()) {
    total += entry.uncompressedSize;
    if (total > MAX_UNPACKED_BYTES) {
      return false;
    }
    const content = await archive.openReadStreamPromise(entry);
    await new Promise((resolve, reject) => {
      content.on('error', reject).on('end', resolve).resume();
    });
  }
  return true;
}

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk as Buffer);
}
const file = Buffer.concat(chunks);
const result = (await fits(file))
  ? { text: (await mammoth.extractRawText({ buffer: file })).value }
  : { refused: 'This file is too large once unpacked' };
process.stdout.write(JSON.stringify(result));
