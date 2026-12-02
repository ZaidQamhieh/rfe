const { FILE_PATHS } = jest.requireActual<{ FILE_PATHS?: string }>('../../../plugins/withRfeAndroid');

it('lets the file provider hand over app-storage downloads and nothing else from the private files folder', () => {
  const privateEntries = [...(FILE_PATHS ?? '').matchAll(/<files-path\b[^>]*\bpath="([^"]*)"/g)].map((m) => m[1]);
  // The transfer journals sit beside this folder under files/, so a wider path would expose them.
  expect(privateEntries).toEqual(['downloads/']);
});
