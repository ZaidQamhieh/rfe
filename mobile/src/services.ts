import { Directory, Paths } from 'expo-file-system';
import { openDatabaseSync } from 'expo-sqlite';

import { AgentClient } from './core/api/agentClient';
import { DeviceIdentity } from './core/security/deviceIdentity';
import { HostStore, type KeyValueStore } from './core/storage/hostStore';
import { SettingsRepo } from './core/settings/settings';
import { importLegacyState, type ImportReport } from './core/storage/legacyImport';
import { offlineBodies, nativeSecureStore, nativeTransport, secureRandomBytes, probeFingerprint, deviceIdNative, transfers } from './core/native';
import { clearStaleTransfers } from './features/transfers/clearStaleTransfers';
import Rfe from '../modules/rfe-transport/src/RfeTransportModule';
import type { Host } from './core/models/host';
import { ignoreError } from './core/log';
import { contactRecorder } from './core/reachability';

import type { PairingDeps } from './features/pairing/pairingService';
import { selectPairedHost } from './features/hosts/activeSelection';

import { forgetRoots } from './features/explorer/rootsCache';
import { ListingCache, type ListingBackend } from './core/storage/listingCache';

// Non-secret key/value storage in SQLite. Secrets never touch it.
const db = openDatabaseSync('rfe.db');
db.execSync('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL)');

const kv: KeyValueStore = {
  async get(key) {
    return db.getFirstSync<{ v: string }>('SELECT v FROM kv WHERE k = ?', key)?.v ?? null;
  },
  async set(key, value) {
    db.runSync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', key, value);
  },
  async remove(key) {
    db.runSync('DELETE FROM kv WHERE k = ?', key);
  },
};

/**
 * Cached file bytes are named by a hash of host and path, so one host's files cannot be picked out: forgetting a
 * host empties these regenerable caches (previews, thumbnails, PDF pages and the share/open hand-off copies).
 * The folders themselves stay, because their owners keep a handle to them (audit F-17).
 */
const CONTENT_CACHE_DIRS = ['preview', 'thumbs', 'pdfpages', 'share', 'open'];
function clearContentCaches() {
  for (const name of CONTENT_CACHE_DIRS) {
    try {
      const dir = new Directory(Paths.cache, name);
      if (dir.exists) for (const f of dir.list()) f.delete();
    } catch {
      // best effort: a file in use is evicted by the cache's own size cap later
    }
  }
}

export const hostStore = new HostStore(kv, nativeSecureStore, async (id) => {
  // Forgetting a host drops everything cached for it: listings, encrypted offline bodies, file caches, root paths.
  clearContentCaches();
  await Promise.allSettled([listingCache.evictHost(id), offlineBodies.evictHost(id), forgetRoots(kv, id)]);
});
export const settingsRepo = new SettingsRepo(kv);
export const keyValue: KeyValueStore = kv;
const identity = new DeviceIdentity(nativeSecureStore, secureRandomBytes);

let imported: Promise<ImportReport> | undefined;
/** Runs the one-time Flutter state import (idempotent). */
export function ensureLegacyImport(): Promise<ImportReport> {
  imported ??= Rfe.legacyPrefsReadAll().then((prefs) => importLegacyState(prefs, kv, nativeSecureStore));
  return imported;
}

/** Keeps each computer's "last seen" current from every request that succeeds, wherever in the app it was made. */
const noteContact = contactRecorder((hostId, at) => void hostStore.setLastSeen(hostId, at).catch(ignoreError('remember last seen')));

/** Builds a client for a paired host using only its secure-store pin and token. */
export async function clientForHost(host: Host, probeLanFirst = false, timeoutMs?: number): Promise<AgentClient> {
  const [pin, token] = await Promise.all([hostStore.getPin(host.id), hostStore.getToken(host.id)]);
  return new AgentClient(host, {
    transport: nativeTransport,
    deviceToken: token ?? undefined,
    pinnedFingerprint: pin,
    probeLanFirst,
    timeoutMs,
    onContact: () => noteContact(host.id),
  });
}

export const pairingDeps: PairingDeps = {
  transport: nativeTransport,
  identity,
  store: hostStore,
  deviceId: deviceIdNative,
  probe: probeFingerprint,
  randomBytes: secureRandomBytes,
  clearStaleTransfers: (hostId) => clearStaleTransfers(hostId, transfers),
  selectHost: (hostId) => selectPairedHost(kv, hostId),
};

db.execSync('CREATE TABLE IF NOT EXISTS listing_cache (host TEXT NOT NULL, path TEXT NOT NULL, fetched_at INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (host, path))');

const listingBackend: ListingBackend = {
  async get(host, path) {
    const r = db.getFirstSync<{ json: string; fetched_at: number }>('SELECT json, fetched_at FROM listing_cache WHERE host = ? AND path = ?', host, path);
    return r ? { json: r.json, fetchedAt: r.fetched_at } : null;
  },
  async put(host, path, json, fetchedAt) {
    db.runSync('INSERT OR REPLACE INTO listing_cache (host, path, fetched_at, json) VALUES (?, ?, ?, ?)', host, path, fetchedAt, json);
  },
  async list(host) {
    return db.getAllSync<{ path: string; fetched_at: number }>('SELECT path, fetched_at FROM listing_cache WHERE host = ? ORDER BY fetched_at ASC', host).map((r) => ({ path: r.path, fetchedAt: r.fetched_at }));
  },
  async remove(host, path) {
    db.runSync('DELETE FROM listing_cache WHERE host = ? AND path = ?', host, path);
  },
  async removeHost(host) {
    db.runSync('DELETE FROM listing_cache WHERE host = ?', host);
  },
};

export const listingCache = new ListingCache(listingBackend);
