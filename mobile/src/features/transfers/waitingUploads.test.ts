import type { TransferRecord } from '../../core/native';
import { rememberWaitingUpload, resumeWaitingUploads, noteUploadState } from './waitingUploads';

const mockKv = new Map<string, string>();
jest.mock('../../services', () => ({
  keyValue: { get: async (k: string) => mockKv.get(k) ?? null, set: async (k: string, v: string) => void mockKv.set(k, v) },
}));

const record = (over: Partial<TransferRecord>) => ({ id: 'u1', state: 'QUEUED', received: 0, error: null, ...over }) as TransferRecord;

it('still resumes after a restart interrupts a retry of an upload that could not connect', async () => {
  await rememberWaitingUpload('u1');
  await noteUploadState(record({ state: 'FAILED', error: 'ERR_CONNECTION: no answer' }));
  const resume = jest.fn(async () => {});
  await resumeWaitingUploads([record({ state: 'PAUSED' })], resume);
  expect(resume).toHaveBeenCalledWith('u1');
});

it('forgets an upload that failed for another reason', async () => {
  await rememberWaitingUpload('u2');
  await noteUploadState(record({ id: 'u2', state: 'FAILED', error: 'ERR_STORAGE_FULL: full' }));
  const resume = jest.fn(async () => {});
  await resumeWaitingUploads([record({ id: 'u2', state: 'PAUSED' })], resume);
  expect(resume).not.toHaveBeenCalled();
});
