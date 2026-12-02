import { shouldRerunAfterReconnect } from './searchLogic';

describe('shouldRerunAfterReconnect', () => {
  const base = { online: true, failed: true, text: 'lesser' };
  it('reruns a failed search when the computer is back', () => expect(shouldRerunAfterReconnect(base)).toBe(true));
  it('waits while the computer is still away', () => expect(shouldRerunAfterReconnect({ ...base, online: false })).toBe(false));
  it('leaves a search that did not fail alone', () => expect(shouldRerunAfterReconnect({ ...base, failed: false })).toBe(false));
  it('does nothing for blank or spaces-only text', () => {
    expect(shouldRerunAfterReconnect({ ...base, text: '' })).toBe(false);
    expect(shouldRerunAfterReconnect({ ...base, text: '   ' })).toBe(false);
  });
});
