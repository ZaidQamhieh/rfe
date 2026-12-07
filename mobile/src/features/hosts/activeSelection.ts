import type { Host } from '../../core/models/host';
import type { KeyValueStore } from '../../core/storage/hostStore';

/** The one piece of persisted Home state: the host that was open last, so the same computer is shown after a restart. */
export const LAST_HOST_KEY = 'rfe_last_host_v1';

export const readLastHostId = (kv: KeyValueStore): Promise<string | null> => kv.get(LAST_HOST_KEY);

/** Id of a computer paired a moment ago that is not yet the active one; null once it is, or another choice is stored. */
let justPairedId: string | null = null;

/** Stores [id] as the computer opened last; this choice replaces any just-paired computer still waiting to be shown. */
export const writeLastHostId = (kv: KeyValueStore, id: string): Promise<void> => {
  justPairedId = null;
  return kv.set(LAST_HOST_KEY, id);
};

/**
 * Makes a newly paired computer the selected one: stores it as opened last and has pickHomeHost prefer it over the
 * computer active until then. A screen whose computer list predates the pairing keeps its choice until it reloads.
 */
export async function selectPairedHost(kv: KeyValueStore, id: string): Promise<void> {
  await writeLastHostId(kv, id);
  justPairedId = id;
}

/** True when [id] was paired after [hosts] was read, so a screen holding that list must not replace or clear it. */
export const pairedSinceListed = (hosts: readonly Host[], id: string | null | undefined): boolean =>
  id != null && id === justPairedId && !hosts.some((h) => h.id === id);

/**
 * The host Home and Workspaces treat as selected: a just-paired one, else the in-memory active host if it is still
 * paired, else the last one opened, else the first paired host. Null only when nothing is paired.
 */
export function pickHomeHost(hosts: readonly Host[], activeId: string | null | undefined, lastId: string | null | undefined): Host | null {
  // Once the just-paired computer is active it needs no preference, and later switches must not be overridden.
  if (activeId === justPairedId && hosts.some((h) => h.id === activeId)) justPairedId = null;
  return hosts.find((h) => h.id === justPairedId) ?? hosts.find((h) => h.id === activeId) ?? hosts.find((h) => h.id === lastId) ?? hosts[0] ?? null;
}
