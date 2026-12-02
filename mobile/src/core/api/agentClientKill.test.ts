import { AgentClient, type Transport } from './agentClient';
import type { Host } from '../models/host';

const PIN = 'ab'.repeat(32);
const host: Host = { id: 'h1', label: 'PC', address: '192.168.1.2:8765', tailscaleAddress: '100.1.2.3:8765' };

describe('AgentClient.killAppProcess', () => {
  const rec = (status: number, body: unknown) => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const transport: Transport = {
      async request(a) {
        calls.push({ url: a.url, method: a.method, body: a.bodyText ? JSON.parse(a.bodyText) : null });
        return { status, headers: {}, bodyText: JSON.stringify(body) };
      },
    };
    return { client: new AgentClient(host, { transport, deviceToken: 't', pinnedFingerprint: PIN }), calls };
  };

  it('posts the force flag to the encoded process path and returns the status', async () => {
    const { client, calls } = rec(202, { status: 'terminating' });
    await expect(client.killAppProcess('app/1', 'proc_ab', false)).resolves.toBe('terminating');
    await client.killAppProcess('app/1', 'proc_ab', true);
    expect(calls.map((c) => `${c.method} ${c.url.split('/v1')[1]} ${JSON.stringify(c.body)}`)).toEqual([
      'POST /apps/app%2F1/processes/proc_ab/kill {"force":false}',
      'POST /apps/app%2F1/processes/proc_ab/kill {"force":true}',
    ]);
  });

  it('kills a whole app in one request and returns the count', async () => {
    const { client, calls } = rec(202, { status: 'killed', count: 3 });
    await expect(client.killApp('app/1', true)).resolves.toBe(3);
    expect(calls.map((c) => `${c.method} ${c.url.split('/v1')[1]} ${JSON.stringify(c.body)}`)).toEqual(['POST /apps/app%2F1/kill {"force":true}']);
    await expect(rec(202, { status: 'killed' }).client.killApp('a', true)).rejects.toThrow('Unexpected app kill response.');
  });

  it('rejects an unexpected reply and surfaces the agent error code', async () => {
    await expect(rec(202, { nope: 1 }).client.killAppProcess('a', 'p', false)).rejects.toThrow('Unexpected app kill response.');
    await expect(rec(404, { code: 'NOT_AVAILABLE', message: 'gone' }).client.killAppProcess('a', 'p', false)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_AVAILABLE' });
  });
});
