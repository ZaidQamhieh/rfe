import { sha256 } from '@noble/hashes/sha2.js';

import {
  AgentApiError,
  abortError,
  AgentClient,
  BAD_RESPONSE,
  isAbortError,
  type Transport,
} from "../../core/api/agentClient";
import { t } from "../../i18n";
import {
  hasFeature,
  isMissingRoute,
  unsupportedByAgent,
} from "../../core/api/compat";
import type { Health, PairResponse } from "../../core/api/models";
import {
  CertPinMismatch,
  MissingCertPin,
  normalizeFingerprint,
} from "../../core/api/pin";
import { sameHostAddress, type Host } from "../../core/models/host";
import type { DeviceIdentity } from "../../core/security/deviceIdentity";
import { sleep as defaultSleep } from "../../core/sleep";
import { ignoreError } from "../../core/log";
import type { HostStore } from "../../core/storage/hostStore";
import { hexToBytes, matchCode } from "./matchCode";

/** A few dropped or busy polls in a row are retried; this many in a row fail the pairing. */
const MAX_TRANSIENT_POLL_ERRORS = 5;
/** Default delay between approval polls. */
const DEFAULT_POLL_MS = 2000;
/** Default device label sent with a pairing request. */
const DEFAULT_DEVICE_LABEL = "Mobile App";

export type PairingDeps = {
  transport: Transport;
  identity: DeviceIdentity;
  store: HostStore;
  /** Returns the Android ID of this phone, or null. */
  deviceId: () => Promise<string | null>;
  deviceLabel?: string;
  /** Performs only a TLS handshake and returns the SHA-256 of the leaf certificate the host at `https://<address>` presents. */
  probe: (url: string) => Promise<string>;
  randomBytes: (n: number) => Uint8Array;
  /** Clears the stale transfer rows of the computer with the given id. */
  clearStaleTransfers?: (hostId: string) => Promise<void>;
  /** Makes the computer with the given id the one the app shows after pairing. */
  selectHost?: (hostId: string) => Promise<void>;
};

export type PairingTarget = { address: string; fingerprint: string };

/** Fields of the pairing QR: `{"address","certFingerprint","pairingCode"}`. */
export type PairingQr = { address: string; certFingerprint: string; pairingCode: string; username?: string };

export type QrParseError = 'invalidQrFormat' | 'qrMissingFields' | 'qrInvalidFingerprint';

export function parsePairingQr(raw: string): { ok: true; qr: PairingQr } | { ok: false; error: QrParseError } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalidQrFormat' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, error: 'invalidQrFormat' };
  const j = json as Record<string, unknown>;
  if (typeof j.address !== 'string' || typeof j.certFingerprint !== 'string' || typeof j.pairingCode !== 'string') {
    return { ok: false, error: 'qrMissingFields' };
  }
  const fp = normalizeFingerprint(j.certFingerprint);
  if (fp === null) return { ok: false, error: 'qrInvalidFingerprint' };
  const username = typeof j.username === "string" && j.username.trim() ? j.username.trim() : undefined;
  return { ok: true, qr: { address: j.address, certFingerprint: fp, pairingCode: j.pairingCode, username } };
}

/** Builds the message the device key signs from a certificate fingerprint and a nonce. */
export const proofMessage = (fingerprintHex: string, nonce: string) => `rfe-device-proof-v2\n${fingerprintHex.toLowerCase()}\n${nonce}`;

async function proof(client: AgentClient, identity: DeviceIdentity, fingerprintHex: string) {
  // Requests the challenge through the pinned client, which rejects a wrong host.
  const nonce = await client.challenge();
  return {
    devicePublicKey: await identity.publicKeyBase64(),
    nonce,
    signature: await identity.signBase64(proofMessage(fingerprintHex, nonce)),
  };
}

/**
 * Throws when a saved computer at this address has a different certificate; otherwise returns 'known' if one is saved at this address, else 'new'.
 */
export async function checkKnownPin(deps: PairingDeps, target: PairingTarget): Promise<'known' | 'new'> {
  const same = (await deps.store.listHosts()).filter((h) => sameHostAddress(h.address, target.address));
  if (same.some((h) => normalizeFingerprint(h.certFingerprint) !== target.fingerprint)) throw new CertPinMismatch();
  return same.length > 0 ? 'known' : 'new';
}

const incompleteResponse = () => new AgentApiError(0, BAD_RESPONSE, t('pairingResponseIncomplete'));

const deviceIdFor = async (deps: PairingDeps): Promise<string | undefined> => (await deps.deviceId()) ?? undefined;

async function commit(deps: PairingDeps, target: PairingTarget, resp: PairResponse): Promise<Host> {
  const pin = normalizeFingerprint(target.fingerprint);
  if (pin === null) throw new MissingCertPin();
  if (!resp.deviceToken || !resp.deviceId) throw incompleteResponse();
  // Reuses the saved entry that matches this certificate or device id, keeping its name and other saved settings; only address, pin and token are updated.
  const saved = await deps.store.listHosts();
  let known = saved.find((h) => normalizeFingerprint(h.certFingerprint) === pin);
  for (const h of known ? [] : saved) {
    if ((await deps.store.getPin(h.id)) === pin) {
      known = h;
      break;
    }
  }
  known ??= saved.find((h) => h.id === resp.deviceId);
  const host: Host = {
    ...known,
    id: known?.id ?? resp.deviceId,
    label: known?.label ?? (resp.agentName || target.address),
    address: target.address.trim(),
    certFingerprint: pin,
    tailscaleAddress: resp.tailscaleAddress ?? known?.tailscaleAddress,
  };
  await deps.store.commitPairing(host, { token: resp.deviceToken, fingerprint: pin });
  // Merges duplicate entries after the commit; a failure is ignored.
  await deps.store.mergeDuplicates().catch(ignoreError('merge duplicate computers after pairing'));
  await deps.clearStaleTransfers?.(host.id).catch(ignoreError('clear stale transfers after pairing'));
  await deps.selectHost?.(host.id).catch(ignoreError('select the newly paired computer'));
  return host;
}

/** Thrown when the computer has both account options off. */
export class AccountsOffError extends Error {}

/** Throws AccountsOffError when the computer reports its account options are off. */
async function assertAccountsOn(client: AgentClient): Promise<void> {
  if (!(await client.health()).accountsOn) throw new AccountsOffError('accounts are off');
}

/** Returns whether the computer's account options are on, or null when that cannot be read. */
export async function probeAccountsOn(deps: PairingDeps, address: string): Promise<boolean | null> {
  try {
    const target = await probeTarget(deps, address);
    return (await pinnedClient(deps, target).health()).accountsOn;
  } catch (e) {
    // A certificate mismatch or missing pin is the caller's to show; any other failure reads as unknown.
    if (e instanceof CertPinMismatch || e instanceof MissingCertPin) throw e;
    return null;
  }
}

function pinnedClient(deps: PairingDeps, target: PairingTarget): AgentClient {
  const pin = normalizeFingerprint(target.fingerprint);
  if (pin === null) throw new MissingCertPin();
  return new AgentClient(
    { id: 'pairing_probe', label: 'probe', address: target.address.trim(), certFingerprint: pin },
    { transport: deps.transport, pinnedFingerprint: pin },
  );
}

export async function pairWithCode(deps: PairingDeps, target: PairingTarget, pairingCode: string): Promise<Host> {
  const client = pinnedClient(deps, target);
  const p = await proof(client, deps.identity, target.fingerprint);
  const resp = await client.pair({
    pairingCode: pairingCode.trim(),
    deviceLabel: deps.deviceLabel ?? DEFAULT_DEVICE_LABEL,
    ...p,
    deviceId: await deviceIdFor(deps),
  });
  return commit(deps, target, resp);
}

export async function loginWithAccount(
  deps: PairingDeps,
  target: PairingTarget,
  creds: { username: string; password: string },
): Promise<Host> {
  await checkKnownPin(deps, target);
  const client = pinnedClient(deps, target);
  await assertAccountsOn(client);
  const p = await proof(client, deps.identity, target.fingerprint);
  const resp = await client.login({
    username: creds.username.trim(),
    password: creds.password,
    deviceLabel: deps.deviceLabel ?? DEFAULT_DEVICE_LABEL,
    ...p,
    deviceId: await deviceIdFor(deps),
  });
  return commit(deps, target, resp);
}

/**
 * "Sign in with account server": [accountClient] is a client for a saved computer (the account server) this phone
 * already logged in to with a password. The member computer (the pinned [target]) issues a challenge, the account
 * server signs an assertion that names this phone's key, that challenge and the member's certificate, and the member
 * accepts it at /login. The password never reaches the member, and the assertion is used once, never stored or logged.
 * The member decides whether it trusts that account server; this phone only relays.
 */
export async function loginWithAccountServer(
  deps: PairingDeps,
  target: PairingTarget,
  accountClient: AgentClient,
  accountHostId?: string,
): Promise<Host> {
  await checkKnownPin(deps, target);
  const pin = normalizeFingerprint(target.fingerprint);
  if (pin === null) throw new MissingCertPin();
  const client = pinnedClient(deps, target);
  const p = await proof(client, deps.identity, pin);
  const { assertion } = await accountClient.accountAssertion({
    audience: pin,
    devicePublicKey: p.devicePublicKey,
    memberNonce: p.nonce,
  });
  const resp = await client.login({
    assertion,
    deviceLabel: deps.deviceLabel ?? DEFAULT_DEVICE_LABEL,
    ...p,
    deviceId: await deviceIdFor(deps),
  });
  const host = await commit(deps, target, resp);
  if (accountHostId === undefined) return host;
  // Records the account server that signed this sign-in.
  const saved = await deps.store.patchHost(host.id, { signedInVia: accountHostId }).catch((e) => {
    ignoreError('account sign-in: record the account')(e);
    return false;
  });
  return saved ? { ...host, signedInVia: accountHostId } : host;
}

export async function registerAccount(
  deps: PairingDeps,
  target: PairingTarget,
  a: { pairingCode: string; username: string; password: string },
): Promise<Host> {
  await checkKnownPin(deps, target);
  const client = pinnedClient(deps, target);
  await assertAccountsOn(client);
  const p = await proof(client, deps.identity, target.fingerprint);
  const resp = await client.register({
    pairingCode: a.pairingCode.trim(),
    username: a.username.trim(),
    password: a.password,
    deviceLabel: deps.deviceLabel ?? DEFAULT_DEVICE_LABEL,
    ...p,
    deviceId: await deviceIdFor(deps),
  });
  return commit(deps, target, resp);
}

/** The owner rejected the request on the computer. */
export class PairRejected extends Error {
  constructor() {
    super('The computer declined this pairing request.');
    this.name = 'PairRejected';
  }
}

/** Nobody answered on the computer in time. */
export class PairExpired extends Error {
  constructor() {
    super('The pairing request timed out. Ask again and approve it on the computer.');
    this.name = 'PairExpired';
  }
}

export type PairRequestHandle = { target: PairingTarget; requestId: string; clientNonce: string; matchCode: string; expiresInSeconds: number };

/**
 * Returns the address and the certificate fingerprint the host at [address] presents.
 */
export async function probeTarget(deps: PairingDeps, address: string): Promise<PairingTarget> {
  const authority = address.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const fp = normalizeFingerprint(await deps.probe(`https://${authority}`));
  if (fp === null) throw new MissingCertPin();
  return { address: authority, fingerprint: fp };
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const mapMissingRoute = (e: unknown): never => {
  throw isMissingRoute(e) ? unsupportedByAgent("pairRequest") : e;
};

// An older agent answers a pair request it cannot parse with 400 BAD_REQUEST; report it as lacking pairing.
const mapOlderPairProtocol = (e: unknown): never => {
  if (e instanceof AgentApiError && e.statusCode === 400 && e.code === "BAD_REQUEST")
    throw unsupportedByAgent("pairRequest");
  return mapMissingRoute(e);
};

/**
 * Asks the computer at [address] to approve this phone and returns the request with the match code derived from the host's pinned certificate.
 */
export async function requestPairing(
  deps: PairingDeps,
  address: string,
  knownHealth?: Health | null,
): Promise<PairRequestHandle> {
  // Health needs a token, so a first pairing usually has none; the route answers instead.
  if (!hasFeature(knownHealth, "pairRequest"))
    throw unsupportedByAgent("pairRequest");
  const target = await probeTarget(deps, address);
  // A saved computer at this address with another certificate is refused, as with a code or an account, never saved as a second copy.
  await checkKnownPin(deps, target);
  const fp = target.fingerprint;
  const client = pinnedClient(deps, target);
  const p = await proof(client, deps.identity, fp);
  // Commits to the nonce, then reveals it once the request id is known.
  const clientNonce = hex(deps.randomBytes(16));
  const deviceId = await deviceIdFor(deps);
  const r = await client
    .requestPair({
      deviceLabel: deps.deviceLabel ?? DEFAULT_DEVICE_LABEL,
      clientNonceCommit: hex(sha256(hexToBytes(clientNonce))),
      ...p,
      deviceId,
    })
    .catch(mapOlderPairProtocol);
  if (!r.requestId) throw incompleteResponse();
  await client.revealPair(r.requestId, clientNonce).catch(mapMissingRoute);
  return {
    target,
    requestId: r.requestId,
    clientNonce,
    matchCode: matchCode(fp, clientNonce, r.requestId),
    expiresInSeconds: r.expiresInSeconds,
  };
}

/** Polls until the owner answers; resolves with the paired host. Aborting stops polling. */
export async function awaitPairing(
  deps: PairingDeps,
  h: PairRequestHandle,
  o: { signal?: AbortSignal; intervalMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<Host> {
  const client = pinnedClient(deps, h.target);
  const sleep = o.sleep ?? defaultSleep;
  const now = o.now ?? Date.now;
  const deadline = now() + (h.expiresInSeconds + 5) * 1000;
  let transient = 0;
  while (!o.signal?.aborted) {
    if (now() > deadline) throw new PairExpired();
    let s: Awaited<ReturnType<AgentClient['pairRequestStatus']>> | undefined;
    // Retries only the status request; a failure to save the approved host is not retried.
    try {
      s = await client.pairRequestStatus(h.requestId, h.clientNonce);
      transient = 0;
    } catch (e) {
      if (isAbortError(e)) throw e;
      if (e instanceof CertPinMismatch || e instanceof MissingCertPin) throw e;
      if (e instanceof AgentApiError && e.code === 'NOT_FOUND') throw new PairExpired();
      // A dropped connection or a busy agent is retried; a few in a row is a real failure.
      if (++transient >= MAX_TRANSIENT_POLL_ERRORS) throw e;
    }
    if (s) {
      // Stops without saving when cancelled while the request was in flight.
      if (o.signal?.aborted) throw abortError();
      if (s.status === 'approved') return commit(deps, h.target, s.response);
      if (s.status === 'rejected') throw new PairRejected();
    }
    await sleep(o.intervalMs ?? DEFAULT_POLL_MS);
  }
  throw abortError();
}