import type { Host } from '../../core/models/host';
import { homeStateView, pairAgainAddress, switcherRowState } from './switcherLogic';

const host = (o: Partial<Host> = {}): Host => ({ id: 'h', label: 'pc', address: '10.0.0.5:8765', ...o }) as Host;
const live = { online: false, checking: false, untrusted: false, activeAddress: null, lastSeen: null };

describe('the computer switcher', () => {
  test('a changed identity beats offline and asks for review, but checking beats everything', () => {
    expect(switcherRowState({ ...live, untrusted: true }, host()).action).toBe('review');
    expect(switcherRowState({ ...live, untrusted: true, checking: true }, host()).kind).toBe('checking');
  });
  test('a removed phone offers Pair again even when the computer answers', () => {
    const s = switcherRowState({ ...live, online: true, refused: true }, host());
    expect([s.kind, s.action, s.off]).toEqual(['refused', 'pair', false]);
  });
  test('offline is asleep only with a network-card address', () => {
    expect(switcherRowState(live, host({ macAddress: 'aa:bb:cc:dd:ee:ff' })).kind).toBe('asleep');
    expect(switcherRowState(live, host({ macAddress: 'aa:bb:cc:dd:ee:ff' })).action).toBe('wake');
    expect(switcherRowState(live, host()).kind).toBe('unreachable');
    expect(switcherRowState(live, host()).action).toBeNull();
  });
  test('an online computer has no button and is not grey', () => {
    const s = switcherRowState({ ...live, online: true }, host());
    expect([s.kind, s.action, s.off]).toEqual(['online', null, false]);
  });
  test('Home shows a panel only for asleep, lost or refused', () => {
    expect(homeStateView({ ...live, online: true }, host())).toBeNull();
    expect(homeStateView({ ...live, untrusted: true }, host())).toBeNull();
    expect(homeStateView({ ...live, checking: true }, host())).toBeNull();
    expect(homeStateView(live, host())).toBe('lost');
    expect(homeStateView(live, host({ macAddress: 'aa:bb:cc:dd:ee:ff' }))).toBe('asleep');
    expect(homeStateView({ ...live, refused: true }, host())).toBe('refused');
  });
  test('Pair again uses the address that answered last, else the saved one', () => {
    expect(pairAgainAddress({ activeAddress: '100.64.0.2:8765' }, host())).toBe('100.64.0.2:8765');
    expect(pairAgainAddress({ activeAddress: null }, host())).toBe('10.0.0.5:8765');
  });
});
