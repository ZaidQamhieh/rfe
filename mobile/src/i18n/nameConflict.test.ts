import { t } from '.';

const body = (collidingCount: number, totalCount: number) => t('nameConflictBody', { collidingCount, totalCount, dest: '/in' });

it('words the name-conflict dialog for one item and for several', () => {
  expect(body(1, 1)).toBe('1 of 1 item already exists in /in.');
  expect(body(1, 3)).toBe('1 of 3 items already exists in /in.');
  expect(body(2, 3)).toBe('2 of 3 items already exist in /in.');
});
