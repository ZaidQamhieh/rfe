import { AgentApiError } from '../../core/api/agentClient';
import { codeProblem, pairProblem, spokenCode, validAddress, waitMinutes } from './gettingInLogic';
import { CertPinMismatch } from '../../core/api/pin';
import { PairExpired, PairRejected } from './pairingService';
describe('pairProblem', () => {
  test('a refusal and a timeout are told apart', () => {
    expect(pairProblem(new PairRejected())).toBe('declined');
    expect(pairProblem(new PairExpired())).toBe('expired');
  });
  test('a computer whose identity changed is not called unreachable', () => {
    expect(pairProblem(new CertPinMismatch())).toBe('identity');
  });
  test('a computer that has not started adding a device is not called unreachable', () => {
    expect(pairProblem(new AgentApiError(409, 'PAIRING_CLOSED', 'pairing is not open on the computer'))).toBe('closed');
    expect(pairProblem(new AgentApiError(409, 'CONFLICT', 'x'))).toBe('failed');
    expect(pairProblem(new AgentApiError(0, 'CONNECTION', 'x'))).toBe('failed');
  });
  test('anything else is a plain failure', () => {
    expect(pairProblem(new Error('boom'))).toBe('failed');
    expect(pairProblem('text')).toBe('failed');
    expect(pairProblem(new AgentApiError(500, 'INTERNAL', 'x'))).toBe('failed');
  });
});

describe('waitMinutes', () => {
  test('rounds up to whole minutes, never below one', () => {
    expect(waitMinutes(120)).toBe(2);
    expect(waitMinutes(121)).toBe(3);
    expect(waitMinutes(30)).toBe(1);
    expect(waitMinutes(0)).toBe(1);
    expect(waitMinutes(Number.NaN)).toBe(1);
  });
});

describe('spokenCode', () => {
  test('spaces the digits and drops the group gap', () => {
    expect(spokenCode('4829 1307')).toBe('4 8 2 9 1 3 0 7');
    expect(spokenCode('')).toBe('');
  });
});

describe('validAddress and codeProblem', () => {
  test('only a host or IP, with an optional port, is asked', () => {
    expect(validAddress('  ')).toBe(false);
    expect(validAddress('not a host!!')).toBe(false);
    expect(validAddress(' 192.168.1.4 ')).toBe(true);
    expect(validAddress('https://studio.local:8765/')).toBe(true);
    expect(validAddress('HTTPS://studio.local')).toBe(true);
    expect(validAddress('http://192.168.1.4:8765')).toBe(true);
    expect(validAddress('my_pc.local')).toBe(true);
    expect(validAddress('studio.tail1234.ts.net.')).toBe(true);
    expect(validAddress('[fe80::1%wlan0]:8765')).toBe(true);
    expect(validAddress('999.1.1.1')).toBe(false);
    expect(validAddress('pc.local:99999')).toBe(false);
    expect(validAddress('pc.local/path')).toBe(false);
  });
  test('a computer that asks to wait is not called unreachable', () => {
    expect(pairProblem(new AgentApiError(429, 'PAIR_BUSY', 'x'))).toBe('busy');
    expect(pairProblem(new AgentApiError(429, 'RATE_LIMITED', 'x'))).toBe('limited');
  });
  test('a code is empty, short or fine', () => {
    expect(codeProblem('', 8)).toBe('empty');
    expect(codeProblem('AB12', 8)).toBe('short');
    expect(codeProblem('AB12CD34', 8)).toBeNull();
  });
});
