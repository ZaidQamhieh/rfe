import type { Host } from '../../core/models/host';
import { MemoryKeyValueStore } from '../../core/storage/hostStore';
import { LAST_HOST_KEY, pairedSinceListed, pickHomeHost, readLastHostId, selectPairedHost, writeLastHostId } from './activeSelection';

const h = (id: string): Host => ({ id, label: id, address: '10.0.0.1:8765' });
const hosts = [h('a'), h('b'), h('c')];

describe('pickHomeHost', () => {
  it('prefers the active host', () => expect(pickHomeHost(hosts, 'b', 'c')?.id).toBe('b'));
  it('falls back to the last opened host when the active one is gone', () => expect(pickHomeHost(hosts, 'zz', 'c')?.id).toBe('c'));
  it('falls back to the first host', () => expect(pickHomeHost(hosts, null, 'gone')?.id).toBe('a'));
  it('is null when nothing is paired', () => expect(pickHomeHost([], 'a', 'b')).toBeNull());
});

describe('last host persistence', () => {
  it('round-trips the id', async () => {
    const kv = new MemoryKeyValueStore();
    expect(await readLastHostId(kv)).toBeNull();
    await writeLastHostId(kv, 'b');
    expect(kv.data.get(LAST_HOST_KEY)).toBe('b');
    expect(await readLastHostId(kv)).toBe('b');
  });
});

describe('a computer paired after the list was read', () => {
  it('stays protected until a list holds it', async () => {
    await selectPairedHost(new MemoryKeyValueStore(), 'new');
    // The stale list: asking for the selected computer must not drop the preference.
    expect(pickHomeHost([], 'new', null)).toBeNull();
    expect(pairedSinceListed([], 'new')).toBe(true);
    expect(pairedSinceListed(hosts, 'new')).toBe(true);
    const reloaded = [...hosts, h('new')];
    expect(pairedSinceListed(reloaded, 'new')).toBe(false);
    expect(pickHomeHost(reloaded, 'new', null)?.id).toBe('new');
    expect(pairedSinceListed(hosts, 'new')).toBe(false);
  });
  it('does not cover another missing computer or none', async () => {
    await selectPairedHost(new MemoryKeyValueStore(), 'new');
    expect(pairedSinceListed(hosts, 'forgotten')).toBe(false);
    expect(pairedSinceListed(hosts, null)).toBe(false);
  });
});
