import type { Transport } from '../../core/api/agentClient';
import { DeviceIdentity } from '../../core/security/deviceIdentity';
import { MemorySecureStore } from '../../core/security/secureStore';
import { HostStore, MemoryKeyValueStore } from '../../core/storage/hostStore';
import { AgentClient } from '../../core/api/agentClient';
import { pickHomeHost, readLastHostId, selectPairedHost, writeLastHostId } from '../hosts/activeSelection';
import { renewMember } from './federatedRenewal';
import { pairWithCode, type PairingDeps } from './pairingService';

const PIN = 'ab'.repeat(32);
const rnd = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 5 + 1) & 255);
const OLD = { id: 'old', label: 'Old PC', address: '10.0.0.1:8765' };

async function setup() {
  const transport: Transport = {
    async request(a) {
      const body = a.url.endsWith('/auth/challenge') ? { nonce: 'n-1', proof: 'v2' } : { deviceToken: 'tok', deviceId: 'new', agentName: 'New PC' };
      return { status: 200, headers: {}, bodyText: JSON.stringify(body) };
    },
  };
  const secure = new MemorySecureStore();
  const kv = new MemoryKeyValueStore();
  const store = new HostStore(kv, secure);
  await store.commitPairing(OLD, { token: 'old-tok', fingerprint: 'cd'.repeat(32) });
  await writeLastHostId(kv, OLD.id);
  const deps: PairingDeps = {
    transport, identity: new DeviceIdentity(secure, rnd), store, deviceId: async () => 'android-id-1', probe: async () => PIN, randomBytes: rnd,
    selectHost: (id) => selectPairedHost(kv, id),
  };
  const pair = () => pairWithCode(deps, { address: '10.0.0.2:8765', fingerprint: PIN }, 'CODE');
  return { deps, store, kv, pair };
}

describe('the computer just paired becomes the selected one', () => {
  it('wins over the computer that was active, once the screen has the new list', async () => {
    const { store, kv, pair } = await setup();
    const host = await pair();
    // Home still holds the list from before pairing: it must keep showing it unchanged, not write the old choice back.
    expect(pickHomeHost([OLD], OLD.id, OLD.id)?.id).toBe(OLD.id);
    expect(await readLastHostId(kv)).toBe(host.id);
    expect(pickHomeHost(await store.listHosts(), OLD.id, OLD.id)?.id).toBe(host.id);
  });

  it('gives way to the next computer the user selects', async () => {
    const { store, kv, pair } = await setup();
    await pair();
    await writeLastHostId(kv, OLD.id);
    expect(pickHomeHost(await store.listHosts(), OLD.id, OLD.id)?.id).toBe(OLD.id);
  });

  it('stops overriding once it is the active computer', async () => {
    const { store, pair } = await setup();
    const host = await pair();
    const hosts = await store.listHosts();
    pickHomeHost(hosts, host.id, host.id);
    // Another screen switches the active computer without storing it.
    expect(pickHomeHost(hosts, OLD.id, host.id)?.id).toBe(OLD.id);
  });

  it('a background renewal of a saved sign-in does not switch the selected computer', async () => {
    const { deps, store, kv } = await setup();
    await store.commitPairing({ id: 'new', label: 'Member', address: '10.0.0.2:8765', signedInVia: OLD.id }, { token: 't', fingerprint: PIN });
    const account = new AgentClient(
      { id: OLD.id, label: OLD.label, address: OLD.address, certFingerprint: PIN },
      { transport: { request: async () => ({ status: 200, headers: {}, bodyText: JSON.stringify({ assertion: 'pay.sig', exp: 1 }) }) }, pinnedFingerprint: PIN },
    );
    expect(await renewMember({ pairing: deps, clientFor: async () => account }, 'new')).toBe(true);
    expect(await readLastHostId(kv)).toBe(OLD.id);
    expect(pickHomeHost(await store.listHosts(), OLD.id, OLD.id)?.id).toBe(OLD.id);
  });

  it('a selection that cannot be stored does not fail the pairing', async () => {
    const { deps, pair } = await setup();
    deps.selectHost = async () => {
      throw new Error('disk full');
    };
    await expect(pair()).resolves.toMatchObject({ id: 'new' });
  });
});
