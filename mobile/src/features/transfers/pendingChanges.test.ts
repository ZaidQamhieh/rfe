import { AgentApiError } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import { MemoryKeyValueStore } from '../../core/storage/hostStore';
import { t } from '../../i18n';
import { PendingChanges, seenOf } from './pendingChanges';

const offline = () => new AgentApiError(0, 'CONNECTION', 'no answer');
const file = (over: Partial<Entry> = {}): Entry => ({ name: 'a.txt', path: '/d/a.txt', isDir: false, size: 3, modified: '2026-01-01T00:00:00Z', isSymlink: false, ...over });
const fakeClient = () => ({
  createFolder: jest.fn(async (_p: string) => file()),
  createFile: jest.fn(async (_p: string) => file()),
  rename: jest.fn(async (_a: string, _b: string) => file()),
  delete: jest.fn(async (_p: string[], _o?: unknown) => ({ results: [], failed: [] as { path: string; ok: boolean; errorMessage?: string }[] })),
  meta: jest.fn(async (_p: string) => file()),
  putContent: jest.fn(async (_p: string, _t: string, _b?: string) => file({ modified: '2026-02-02T00:00:00Z' })),
});
const make = async () => {
  const kv = new MemoryKeyValueStore();
  const queue = new PendingChanges(kv);
  const client = fakeClient();
  return { kv, queue, client, run: () => queue.replay('h1', async () => client) };
};

it('keeps queued changes across an app restart and replays them in order', async () => {
  const { kv, queue } = await make();
  await queue.add('h1', [{ kind: 'newFolder', path: '/d/n' }, { kind: 'rename', path: '/d/a.txt', to: '/d/b.txt', seen: seenOf(file()) }]);
  const restarted = new PendingChanges(kv);
  const client = fakeClient();
  await restarted.replay('h1', async () => client);
  expect(client.createFolder).toHaveBeenCalledWith('/d/n');
  expect(client.rename).toHaveBeenCalledWith('/d/a.txt', '/d/b.txt');
  expect(client.createFolder.mock.invocationCallOrder[0]).toBeLessThan(client.rename.mock.invocationCallOrder[0]);
  expect(restarted.list()).toEqual([]);
});

it('stops at a connection failure and leaves everything waiting', async () => {
  const { queue, client, run } = await make();
  await queue.add('h1', [{ kind: 'newFolder', path: '/d/n' }, { kind: 'newFile', path: '/d/f' }]);
  client.createFolder.mockRejectedValueOnce(offline());
  await run();
  expect(client.createFile).not.toHaveBeenCalled();
  expect(queue.list().map((c) => c.error)).toEqual([null, null]);
});

it('keeps a refused change listed with its reason, does the later ones, and tries it again only when asked', async () => {
  const { queue, client, run } = await make();
  await queue.add('h1', [{ kind: 'newFolder', path: '/d/n' }, { kind: 'newFile', path: '/d/f' }]);
  client.createFolder.mockRejectedValueOnce(new AgentApiError(409, 'CONFLICT', 'destination already exists'));
  await run();
  await run();
  expect(client.createFolder).toHaveBeenCalledTimes(1);
  expect(client.createFile).toHaveBeenCalledTimes(1);
  expect(queue.list().map((c) => c.error)).toEqual([t('pcNameExists')]);
  await queue.retry(queue.list()[0].id);
  await run();
  expect(queue.list()).toEqual([]);
});

it.each([
  ['delete', { kind: 'delete', path: '/d/a.txt', permanent: true, seen: seenOf(file()) }],
  ['rename', { kind: 'rename', path: '/d/a.txt', to: '/d/b.txt', seen: seenOf(file()) }],
] as const)('does not %s a different file than the one chosen', async (_n, spec) => {
  const { queue, client, run } = await make();
  await queue.add('h1', [spec]);
  client.meta.mockResolvedValue(file({ size: 99 }));
  await run();
  expect(client.delete).not.toHaveBeenCalled();
  expect(client.rename).not.toHaveBeenCalled();
  expect(queue.list()[0].error).toBe(t('pcChanged'));
});

it('says a file to delete is gone, and keeps a delete the computer refused', async () => {
  const { queue, client, run } = await make();
  const spec = { kind: 'delete', path: '/d/a.txt', permanent: false, seen: seenOf(file()) } as const;
  await queue.add('h1', [spec, spec]);
  client.meta.mockRejectedValueOnce(new AgentApiError(404, 'PATH_NOT_FOUND', 'gone'));
  client.delete.mockResolvedValueOnce({ results: [], failed: [{ path: '/d/a.txt', ok: false, errorMessage: 'permission denied' }] });
  await run();
  expect(queue.list().map((c) => c.error)).toEqual([t('pcGone'), 'permission denied']);
});

it('never overwrites a file that changed since it was opened, unless the owner says so', async () => {
  const { queue, client, run } = await make();
  await queue.add('h1', [{ kind: 'save', path: '/d/a.txt', text: 'mine', baseModified: 'old', overwrite: false }]);
  client.putContent.mockRejectedValueOnce(new AgentApiError(409, 'STALE_WRITE', 'changed'));
  await run();
  expect(client.putContent).toHaveBeenCalledWith('/d/a.txt', 'mine', 'old');
  expect(queue.list()[0]).toMatchObject({ error: t('pcFileChanged'), text: 'mine', stale: true });
  await queue.retry(queue.list()[0].id, { overwrite: true });
  await run();
  expect(client.putContent).toHaveBeenLastCalledWith('/d/a.txt', 'mine', undefined);
  expect(queue.list()).toEqual([]);
});

it('keeps text typed while an older save of the same file is being sent', async () => {
  const { queue, client, run } = await make();
  const save = (text: string) => ({ kind: 'save', path: '/d/a.txt', text, baseModified: 'old', overwrite: false }) as const;
  await queue.add('h1', [save('one')]);
  client.putContent.mockImplementationOnce(async () => {
    await queue.add('h1', [save('two')]);
    return file({ modified: 'after-one' });
  });
  await run();
  expect(client.putContent.mock.calls).toEqual([['/d/a.txt', 'one', 'old'], ['/d/a.txt', 'two', 'after-one']]);
  expect(queue.list()).toEqual([]);
});

it('cancels a waiting change', async () => {
  const { queue, client, run } = await make();
  await queue.add('h1', [{ kind: 'newFolder', path: '/d/n' }]);
  await queue.remove(queue.list()[0].id);
  await run();
  expect(client.createFolder).not.toHaveBeenCalled();
});
