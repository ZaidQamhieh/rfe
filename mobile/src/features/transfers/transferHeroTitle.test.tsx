import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { TransferRecord } from '../../core/native';
import { createdIsReal } from '../explorer/metaLogic';
import { TransfersHero } from './TransfersHero';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('lucide-react-native', () => ({ Pause: () => null, Play: () => null }));
jest.mock('../../core/native', () => ({ transfers: {} }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const host = (name: string) => (p: { children?: ReactNode }) => react.createElement(name, p, p.children);
  return { Button: () => null, DuoIcon: () => null, Ring: host('Ring'), Text: host('Text') };
});

const rec = (id: string, state: string) => ({ id, state, direction: 'UPLOAD', received: 0, total: 10 }) as unknown as TransferRecord;

test('the title counts only the transfers that are moving', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(TransfersHero, { moving: [rec('a', 'RUNNING'), rec('b', 'QUEUED')], unfinished: 2, speeds: {} }));
  });
  expect(JSON.stringify(tree.toJSON())).toContain('Moving 1 of 2 files');
});

test('a creation time is shown only where the computer has one', () => {
  expect(createdIsReal('windows')).toBe(true);
  expect(createdIsReal('linux')).toBe(false);
  expect(createdIsReal(undefined)).toBe(false);
});
