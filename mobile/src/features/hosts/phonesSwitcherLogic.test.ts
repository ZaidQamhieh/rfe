import type { Device, PairRequest } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { t } from '../../i18n';
import { canBlockPhone, canEditPhone, canExpandPhone, folderProblem, onlyInsideLabel, pendingPhoneSubtitle, phoneSubtitle, phoneToggles, withoutRequest } from './phonesLogic';
import { homeStateView, pairAgainAddress, switcherRowState } from './switcherLogic';

const dev = (o: Partial<Device> = {}): Device =>
  ({ id: 'd1', label: 'Pixel', created: 1, lastSeen: 0, revoked: false, current: false, browse: true, download: true, upload: false, modify: false, delete: false, share: false, ...o }) as Device;
const host = (o: Partial<Host> = {}): Host => ({ id: 'h', label: 'pc', address: '10.0.0.5:8765', ...o }) as Host;
const live = { online: false, checking: false, untrusted: false, activeAddress: null, lastSeen: null };

describe('folderProblem: a folder typed for a phone must be a full path', () => {
  test.each(['/', '/home/a', 'C:\\', 'C:/data', 'd:\\x y', '\\\\host\\share', '  /padded  '])('%s is accepted', (p) => {
    expect(folderProblem(p)).toBeNull();
  });
  test.each(['', '   '])('blank %j clears the folder', (p) => {
    expect(folderProblem(p)).toBeNull();
  });
  test.each(['home/a', './a', '../a', '~', '~/a', 'C:', 'C:data', '\\a', 'file.txt', '%USERPROFILE%'])('%s is refused', (p) => {
    expect(folderProblem(p)).toBe(t('phonesOnlyInsideBadPath'));
  });
});

describe('what a phone row offers', () => {
  test('a blocked phone shows only Remove, an owner phone shows no toggles, this phone cannot be blocked', () => {
    const blocked = dev({ revoked: true });
    expect(canEditPhone(blocked, true)).toBe(false);
    expect(canExpandPhone(blocked, true)).toBe(true);
    expect(canExpandPhone(blocked, false)).toBe(false);
    expect(canBlockPhone(blocked)).toBe(false);
    expect(canEditPhone(dev({ viaLogin: true }), true)).toBe(false);
    expect(canBlockPhone(dev({ current: true }))).toBe(false);
    expect(canBlockPhone(dev())).toBe(true);
  });
  test('only an owner edits, and only a phone with grants of its own', () => {
    expect(canEditPhone(dev(), true)).toBe(true);
    expect(canEditPhone(dev(), false)).toBe(false);
    expect(canExpandPhone(dev(), false)).toBe(false);
  });
  test('Wake shows only when the computer reports it, and a missing grant reads as off', () => {
    expect(phoneToggles(dev()).map((x) => x.cap)).not.toContain('wake');
    const withWake = phoneToggles(dev({ wake: false }));
    expect(withWake.map((x) => x.cap)).toContain('wake');
    expect(withWake.find((x) => x.cap === 'upload')?.on).toBe(false);
    expect(withWake.find((x) => x.cap === 'browse')?.on).toBe(true);
    expect(phoneToggles({ ...dev(), share: undefined } as unknown as Device).find((x) => x.cap === 'share')?.on).toBe(false);
  });
  test('the subtitle prefers blocked over owner over this phone over last use', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(phoneSubtitle(dev({ revoked: true, viaLogin: true, current: true }), now)).toBe(t('phonesBlockedSub'));
    expect(phoneSubtitle(dev({ viaLogin: true, current: true }), now)).toBe(t('phonesOwner'));
    expect(phoneSubtitle(dev({ current: true }), now)).toBe(t('phonesThisPhoneDetail'));
    expect(phoneSubtitle(dev({ lastSeen: 0 }), now)).toBe(t('phonesNeverUsed'));
  });
  test('where a phone is kept falls back to plain words', () => {
    expect(onlyInsideLabel({ jailRoot: '' })).toBe(t('phonesOnlyInsideAnywhere'));
    expect(onlyInsideLabel({ jailRoot: '/srv' })).toBe('/srv');
  });
});

describe('waiting phones', () => {
  const r = (o: Partial<PairRequest>): PairRequest => ({ id: 'r1', matchCode: '1234 5678', ...o }) as PairRequest;
  test('the subtitle says no number, the number, or whom it would replace', () => {
    expect(pendingPhoneSubtitle(r({ matchCode: '' }))).toBe(t('phonesAskNoNumber'));
    expect(pendingPhoneSubtitle(r({}))).toBe(t('phonesAskNumber', { code: '1234 5678' }));
    expect(pendingPhoneSubtitle(r({ replaces: 'Old phone' }))).toBe(t('phonesAskReplaces', { label: 'Old phone', code: '1234 5678' }));
  });
  test('answering one removes only that one and leaves the list untouched', () => {
    const list = [r({ id: 'a' }), r({ id: 'b' })];
    expect(withoutRequest(list, 'a').map((x) => x.id)).toEqual(['b']);
    expect(withoutRequest(list, 'zzz')).toHaveLength(2);
    expect(list).toHaveLength(2);
  });
});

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
