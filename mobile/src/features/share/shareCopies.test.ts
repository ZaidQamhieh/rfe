import { discardShareCopies } from './shareCopies';

const mockDeleted: string[] = [];

jest.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get parentDirectory() {
      const dir = this.uri.slice(0, this.uri.lastIndexOf('/'));
      return {
        delete: () => {
          if (dir.endsWith('/gone')) throw new Error('missing');
          mockDeleted.push(dir);
        },
      };
    }
  },
}));

test('removes the folder of each share copy and never any other file', () => {
  discardShareCopies([
    { uri: 'file:///cache/rfe-shared/gone/a.txt' },
    { uri: 'file:///cache/rfe-shared/u1/b.txt' },
    { uri: 'file:///cache/other.txt' },
    { uri: 'file:///storage/emulated/0/DCIM/c.jpg' },
  ]);
  expect(mockDeleted).toEqual(['file:///cache/rfe-shared/u1']);
});
