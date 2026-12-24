import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FONT_FILES } from './typst.js';

export type FontStyle = 'regular' | 'bold' | 'italic';

// The code points that a font has a glyph for: the groups of its cmap table in format 12
export function codePoints(font: Buffer): Set<number> {
  const table = (tag: string) => {
    for (let at = 12; at < 12 + font.readUInt16BE(4) * 16; at += 16) {
      if (font.toString('latin1', at, at + 4) === tag) {
        return font.readUInt32BE(at + 8);
      }
    }
    throw new Error(`The font has no ${tag} table`);
  };
  const cmap = table('cmap');
  for (let record = cmap + 4; record < cmap + 4 + font.readUInt16BE(cmap + 2) * 8; record += 8) {
    const at = cmap + font.readUInt32BE(record + 4);
    if (font.readUInt16BE(at) !== 12) {
      continue;
    }
    const covered = new Set<number>();
    for (let group = 0; group < font.readUInt32BE(at + 12); group++) {
      const start = font.readUInt32BE(at + 16 + group * 12);
      for (let code = start; code <= font.readUInt32BE(at + 20 + group * 12); code++) {
        covered.add(code);
      }
    }
    return covered;
  }
  throw new Error('The font has no list of its characters that can be read');
}

// Typst draws an empty box for a character that a font lacks, and the PDF's text may still hold it
export async function readCoverage(
  fonts: string,
): Promise<(text: string, style: FontStyle) => boolean> {
  const read = async (name: string) => codePoints(await readFile(join(fonts, name)));
  const covered: Record<FontStyle, Set<number>> = {
    regular: await read(FONT_FILES.regular),
    bold: await read(FONT_FILES.bold),
    italic: await read(FONT_FILES.italic),
  };
  return (text, style) =>
    Array.from(text).every(
      (char) =>
        /[\s\p{Default_Ignorable_Code_Point}]/u.test(char) ||
        covered[style].has(char.codePointAt(0)!),
    );
}
