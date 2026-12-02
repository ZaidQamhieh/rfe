// Saved computer records: field names and JSON shape of the persisted host list.

import { t } from '../../i18n';

export type HostRoute = 'lan' | 'tailscale' | 'directHttps' | 'custom';

export type HostRouteAddress = { route: HostRoute; address: string };

export type Host = {
  id: string;
  label: string;
  /** Primary authority without scheme, e.g. `192.168.1.20:8765` (LAN). */
  address: string;
  /** Copy of the certificate fingerprint kept with the record. */
  certFingerprint?: string;
  tailscaleName?: string;
  tailscaleAddress?: string;
  /** Owner-configured public HTTPS authority; scheme is always added by the app. */
  internetAddress?: string;
  macAddress?: string;
  /** Owner's note shown under the name; stored on this phone only. */
  note?: string;
  /** Account-server computer whose sign-in this computer uses. */
  signedInVia?: string;
};

/** The name a person sees for a computer: its label, or its address when it has none. */
export function hostDisplayName(host: Pick<Host, 'label' | 'address'>): string {
  return host.label || host.address;
}

const OPTIONAL_FIELDS = [
  'certFingerprint',
  'tailscaleName',
  'tailscaleAddress',
  'internetAddress',
  'macAddress',
  'note',
  'signedInVia',
] as const;

/** Parses a stored record; returns null when it is malformed. */
export function hostFromJson(json: unknown): Host | null {
  if (typeof json !== 'object' || json === null) return null;
  const j = json as Record<string, unknown>;
  if (typeof j.id !== 'string' || typeof j.label !== 'string' || typeof j.address !== 'string') {
    return null;
  }
  const host: Host = { id: j.id, label: j.label, address: j.address };
  for (const f of OPTIONAL_FIELDS) {
    const v = j[f];
    if (typeof v === 'string') host[f] = v;
  }
  return host;
}

export function hostToJson(host: Host): Record<string, string> {
  const out: Record<string, string> = { id: host.id, label: host.label, address: host.address };
  for (const f of OPTIONAL_FIELDS) {
    const v = host[f];
    if (v !== undefined) out[f] = v;
  }
  return out;
}

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

function validPort(port: string | undefined): boolean {
  if (port === undefined) return true;
  const n = Number.parseInt(port, 10);
  return Number.isInteger(n) && n >= MIN_PORT && n <= MAX_PORT && /^[0-9]+$/.test(port);
}

export function validIpv4(address: string): boolean {
  const octets = address.split('.');
  return (
    octets.length === 4 &&
    octets.every((o) => {
      if (o.length === 0 || o.length > 3 || !/^[0-9]+$/.test(o)) return false;
      const v = Number.parseInt(o, 10);
      return v >= 0 && v <= 255;
    })
  );
}

function validIpv6(address: string): boolean {
  if (!address.includes(':')) return false;
  const at = address.indexOf('::');
  const compressed = at >= 0;
  if (compressed && address.indexOf('::', at + 2) >= 0) return false;
  const segments = compressed
    ? [
        ...(at > 0 ? address.slice(0, at).split(':') : []),
        ...(at + 2 < address.length ? address.slice(at + 2).split(':') : []),
      ]
    : address.split(':');
  if (segments.some((s) => s.length === 0)) return false;
  let units = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.includes('.')) {
      if (i !== segments.length - 1 || !validIpv4(s)) return false;
      units += 2;
    } else {
      if (s.length > 4 || !/^[0-9A-Fa-f]{1,4}$/.test(s)) return false;
      units += 1;
    }
  }
  return compressed ? units < 8 : units === 8;
}

/**
 * Turns a typed or pasted Direct HTTPS address into the form that is checked and saved, by dropping one leading
 * "https://" (any case) and trailing slashes. Anything else, such as "http://" or a path, stays and fails the check.
 */
export function normalizeInternetAddress(value: string): string {
  return value.replace(/^https:\/\//i, '').replace(/\/+$/, '');
}

/**
 * Returns true when the value is only a host or [IPv6] address with an optional port,
 * with no scheme, path, credentials or other URL parts.
 */
export function isValidInternetAddress(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) return false;
  if (/[\s\x00-\x1f\x7f]/.test(value) || /[/\\?#@]/.test(value)) return false;

  const v6 = /^\[([0-9A-Fa-f:.]+)\](?::([0-9]{1,5}))?$/.exec(value);
  if (v6) return validIpv6(v6[1]) && validPort(v6[2]);

  const auth = /^([^:[\]]+)(?::([0-9]{1,5}))?$/.exec(value);
  if (!auth) return false;
  const hostname = auth[1];
  if (hostname.length > 253) return false;
  if (/^[0-9]+(?:\.[0-9]+){3}$/.test(hostname) && !validIpv4(hostname)) return false;
  const labels = hostname.split('.');
  if (
    labels.some(
      (l) => l.length === 0 || l.length > 63 || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(l),
    )
  ) {
    return false;
  }
  return validPort(auth[2]);
}

/** True when two addresses name the same computer; case and surrounding spaces are ignored. */
export function sameHostAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Returns the routes in attempt order (LAN, Tailscale, direct HTTPS), without duplicate addresses. */
export function routeAddresses(host: Host): HostRouteAddress[] {
  const seen = new Set<string>();
  const candidates: HostRouteAddress[] = [{ route: 'lan', address: host.address }];
  if (host.tailscaleAddress) candidates.push({ route: 'tailscale', address: host.tailscaleAddress });
  if (host.internetAddress && isValidInternetAddress(host.internetAddress)) {
    candidates.push({ route: 'directHttps', address: host.internetAddress });
  }
  return candidates.filter((c) => {
    if (c.address.length === 0 || seen.has(c.address)) return false;
    seen.add(c.address);
    return true;
  });
}

export function routeForAddress(host: Host, address: string): HostRoute {
  return routeAddresses(host).find((c) => c.address === address)?.route ?? 'custom';
}

/** The name of each connection route, as shown to the owner. */
export const ROUTE_NAME: Record<HostRoute, () => string> = {
  lan: () => t('routeLanName'),
  tailscale: () => t('routeTailscaleName'),
  directHttps: () => t('routeInternetName'),
  custom: () => t('routeCustomName'),
};
