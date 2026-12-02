import { startFolderPoll } from './folderPoll';

function fakeTimers() {
  let tick: (() => void) | null = null;
  let cleared = false;
  return {
    timers: { set: (fn: () => void) => ((tick = fn), 1), clear: () => void (cleared = true) },
    fire: () => tick?.(),
    wasCleared: () => cleared,
  };
}

describe('startFolderPoll', () => {
  it('refreshes on each tick while the app is in the foreground', () => {
    const f = fakeTimers();
    const refresh = jest.fn(() => Promise.resolve());
    startFolderPoll(refresh, () => true, 10, f.timers);
    f.fire();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('skips a tick while the app is in the background', () => {
    const f = fakeTimers();
    const refresh = jest.fn(() => Promise.resolve());
    startFolderPoll(refresh, () => false, 10, f.timers);
    f.fire();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not stack a second refresh on one still running', async () => {
    const f = fakeTimers();
    let done!: () => void;
    const refresh = jest.fn(() => new Promise<void>((r) => (done = r)));
    startFolderPoll(refresh, () => true, 10, f.timers);
    f.fire();
    f.fire();
    expect(refresh).toHaveBeenCalledTimes(1);
    done();
    await Promise.resolve();
    await Promise.resolve();
    f.fire();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stops when told to', () => {
    const f = fakeTimers();
    startFolderPoll(() => Promise.resolve(), () => true, 10, f.timers)();
    expect(f.wasCleared()).toBe(true);
  });
});
