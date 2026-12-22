// Which backups to keep: the newest of each UTC day for 7 days, of each ISO week for 8 weeks and of each
// month for 12 months, each counted with the current one.
//
// `node prune.mjs` reads file names from stdin, one per line, and prints those to delete. Names that are not
// a backup's are ignored.
import { pathToFileURL } from 'node:url';

const DAY_MS = 24 * 3_600_000;
const NAME = /^rt-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.(dump|manifest\.json)\.age$/;

const dayIndex = (date) => Math.floor(date.getTime() / DAY_MS);
// 1970-01-01 was a Thursday, so +3 makes the weeks start on Monday
const weekIndex = (date) => Math.floor((dayIndex(date) + 3) / 7);
const monthIndex = (date) => date.getUTCFullYear() * 12 + date.getUTCMonth();

const RULES = [
  { index: dayIndex, count: 7 },
  { index: weekIndex, count: 8 },
  { index: monthIndex, count: 12 },
];

export function selectKeep(names, now) {
  const backups = new Map();
  for (const name of names) {
    const match = NAME.exec(name);
    if (match) {
      const [, year, month, day, hour, minute, second] = match;
      const at = new Date(Date.UTC(+year, month - 1, +day, +hour, +minute, +second));
      const backup = backups.get(at.getTime()) ?? { at, names: [] };
      backup.names.push(name);
      backups.set(at.getTime(), backup);
    }
  }
  const newestFirst = [...backups.values()].sort((a, b) => b.at - a.at);
  const keep = new Set();
  for (const { index, count } of RULES) {
    const seen = new Set();
    for (const backup of newestFirst) {
      const period = index(backup.at);
      if (backup.names.length === 2 && period > index(now) - count && !seen.has(period)) {
        seen.add(period);
        backup.names.forEach((name) => keep.add(name));
      }
    }
  }
  // Half a backup is what a crash left behind. It may still be of use, so a person decides about it.
  for (const backup of newestFirst) {
    if (backup.names.length !== 2) {
      backup.names.forEach((name) => keep.add(name));
    }
  }
  return keep;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const names = Buffer.concat(chunks).toString('utf8').split('\n');
  const keep = selectKeep(names, new Date());
  for (const name of names) {
    if (NAME.test(name) && !keep.has(name)) {
      console.log(name);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
