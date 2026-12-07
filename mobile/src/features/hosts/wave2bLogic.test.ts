import type { Host } from '../../core/models/host';
import { computerActions, computerActionTarget } from './computerMenuLogic';
import { homeStateView, switcherRowState } from './switcherLogic';

const host = (over: Partial<Host> = {}): Host => ({ id: 'h1', label: 'Studio PC', address: '192.168.1.20:8765', ...over });
const status = (over: Partial<Parameters<typeof switcherRowState>[0]> = {}) => ({ online: false, checking: false, untrusted: false, activeAddress: null, lastSeen: null, ...over });
const NOW = new Date('2026-11-10T12:00:00Z');

describe('switcherRowState', () => {
  it('online has no action and a normal picture', () => {
    const s = switcherRowState(status({ online: true, activeAddress: '192.168.1.20:8765' }), host(), NOW);
    expect(s).toMatchObject({ kind: 'online', off: false, action: null, phrase: 'Connected' });
  });
  it('checking is neither off nor actionable', () => {
    expect(switcherRowState(status({ checking: true }), host(), NOW)).toMatchObject({ kind: 'checking', off: false, action: null });
  });
  it('offline with a network-card address is asleep and offers Wake, with when it was last seen', () => {
    const s = switcherRowState(status({ lastSeen: new Date(NOW.getTime() - 3 * 3600_000) }), host({ macAddress: 'aa:bb:cc:dd:ee:ff' }), NOW);
    expect(s).toMatchObject({ kind: 'asleep', off: true, action: 'wake' });
    expect(s.phrase).toMatch(/^Offline · last seen /);
  });
  it('asleep without a last-seen time just says Offline', () => {
    expect(switcherRowState(status(), host({ macAddress: 'aa:bb:cc:dd:ee:ff' }), NOW).phrase).toBe('Offline');
  });
  it('offline with no network-card address says Offline and has no action', () => {
    expect(switcherRowState(status(), host(), NOW)).toMatchObject({ kind: 'unreachable', off: true, action: null, phrase: 'Offline' });
  });
  it('a changed identity wins over everything and offers Review', () => {
    expect(switcherRowState(status({ online: true, untrusted: true }), host({ macAddress: 'aa:bb:cc:dd:ee:ff' }), NOW)).toMatchObject({ kind: 'untrusted', action: 'review', phrase: 'Its identity changed' });
  });
});

describe('computer actions', () => {
  it('lists Apps, Trash, About and Settings', () => {
    expect(computerActions(true).map((x) => x.key)).toEqual(['apps', 'trash', 'about', 'settings']);
  });
  it('greys Apps out when the computer has no apps to show', () => {
    expect(computerActions(false).find((x) => x.key === 'apps')).toMatchObject({ disabled: true });
  });
  it('routes per-computer actions with the computer id and Trash without', () => {
    expect(computerActionTarget('about', 'h1')).toEqual({ pathname: '/host/[id]/about', params: { id: 'h1' } });
    expect(computerActionTarget('trash', 'h1')).toEqual({ pathname: '/trash' });
    expect(computerActionTarget('apps', 'h1')).toEqual({ pathname: '/host/[id]/apps', params: { id: 'h1' } });
    expect(computerActionTarget('settings', 'h1')).toEqual({ pathname: '/host/[id]/settings', params: { id: 'h1' } });
  });
});

describe('homeStateView', () => {
  it('offline with a network-card address is asleep, without one it is lost', () => {
    expect(homeStateView(status(), host({ macAddress: 'aa:bb:cc:dd:ee:ff' }))).toBe('asleep');
    expect(homeStateView(status(), host())).toBe('lost');
  });
  it('shows nothing while checking, online, or when the identity changed', () => {
    expect(homeStateView(status({ checking: true }), host())).toBeNull();
    expect(homeStateView(status({ online: true }), host())).toBeNull();
    expect(homeStateView(status({ untrusted: true }), host())).toBeNull();
  });
});
