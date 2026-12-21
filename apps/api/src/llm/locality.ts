import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import type { Locality, ProviderKind } from '@resumetailor/shared';

type LocalityTarget = { kind?: ProviderKind; locality: Locality; baseUrl: string | null };
export type ResolveHost = (host: string) => Promise<string[]>;

const resolveWithDns: ResolveHost = async (host) => {
  const addresses = await lookup(host, { all: true });
  return addresses.map((entry) => entry.address);
};

// IPv6 ranges that carry an IPv4 address inside them and are routed to that address by a gateway:
// NAT64 (RFC 6052 and RFC 8215), SIIT (RFC 6145), 6to4 and Teredo. ipaddr.js names some of them but
// calls none of them "unicast", so they would pass for private; a provider that sits behind one of
// these can be anywhere on the internet, so they count as public.
const TUNNEL_RANGES = [
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '::ffff:0:0:0/96',
  '2002::/16',
  '2001::/32',
].map((cidr) => ipaddr.IPv6.parseCIDR(cidr));

// ipaddr.js calls a public address "unicast"; every other range is loopback, private, link-local, etc.
function isPublic(address: string): boolean {
  const parsed = ipaddr.parse(address);
  if (parsed.kind() === 'ipv6') {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      return v6.toIPv4Address().range() === 'unicast';
    }
    if (TUNNEL_RANGES.some((range) => v6.match(range))) {
      return true;
    }
  }
  return parsed.range() === 'unicast';
}

// A provider marked `local` must really be on this machine or network: its base URL host may not
// resolve to a public address (a single public answer among private ones is enough to refuse it).
export async function assertLocality(
  provider: LocalityTarget,
  resolve: ResolveHost = resolveWithDns,
): Promise<void> {
  if (provider.locality === 'external') {
    return;
  }
  // without a base URL the Ollama client talks to its default, 127.0.0.1
  if (provider.kind === 'ollama' && provider.baseUrl === null) {
    return;
  }
  if (provider.baseUrl === null || !URL.canParse(provider.baseUrl)) {
    throw new Error('A local provider needs a valid base URL');
  }
  // URL.hostname keeps the brackets of an IPv6 literal
  const host = new URL(provider.baseUrl).hostname.replace(/^\[|\]$/g, '');
  const addresses = ipaddr.isValid(host) ? [host] : await resolve(host);
  if (addresses.length === 0) {
    throw new Error(`The host "${host}" did not resolve to any address`);
  }
  const publicAddress = addresses.find(isPublic);
  if (publicAddress !== undefined) {
    throw new Error(
      `A local provider cannot use "${host}": it resolves to the public address ${publicAddress}`,
    );
  }
}

// How long a passed check stays good for the calls made at run time
const RECHECK_AFTER_MS = 60_000;
const passedAt = new Map<string, number>();

// The check a call makes just before it sends anything: a host that was private when the provider
// was saved may resolve elsewhere now (DNS rebinding, or an edited hosts file). A pass is remembered
// for a minute per provider kind and base URL, so a burst of calls does one lookup. A failure is never
// remembered.
export async function assertLocalityAtCall(
  provider: LocalityTarget,
  resolve: ResolveHost = resolveWithDns,
  now: number = Date.now(),
): Promise<void> {
  if (provider.locality === 'external') {
    return;
  }
  const key = `${provider.kind ?? ''} ${provider.baseUrl ?? ''}`;
  const last = passedAt.get(key);
  if (last !== undefined && now - last < RECHECK_AFTER_MS) {
    return;
  }
  await assertLocality(provider, resolve);
  passedAt.set(key, now);
}
