// Postgres can store neither NUL characters nor unpaired surrogates in jsonb (or NUL in text). Text from
// outside can hold both: a pasted posting, a provider's error, a model's reply.
export function isStorable(text: string): boolean {
  return !text.includes('\0') && !/\p{Cs}/u.test(text);
}

// The text with everything the database would refuse replaced
export function storableText(text: string): string {
  return text.replaceAll('\0', '\ufffd').replace(/\p{Cs}/gu, '\ufffd');
}

// The value as JSON would hold it, with every string in it made storable
export function storableJson(value: unknown): unknown {
  const clean = (item: unknown): unknown => {
    if (typeof item === 'string') {
      return storableText(item);
    }
    if (Array.isArray(item)) {
      return item.map(clean);
    }
    if (typeof item === 'object' && item !== null) {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [storableText(key), clean(inner)]),
      );
    }
    return item;
  };
  return clean(JSON.parse(JSON.stringify(value) ?? 'null'));
}
