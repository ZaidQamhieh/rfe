const { patchShareModule } = jest.requireActual<{ patchShareModule: (source: string) => string }>('../../../plugins/patchShareLibrary');
const fs = jest.requireActual<{ readFileSync: (p: string, e: string) => string }>('fs');
const path = jest.requireActual<{ join: (...p: string[]) => string; dirname: (p: string) => string }>('path');

/** The module source as the library ships it, so the tests do not depend on whether this checkout is already patched. */
const shipped = fs.readFileSync(path.join(__dirname, '__fixtures__', 'ExpoShareIntentModule.kt.txt'), 'utf8');
const out = patchShareModule(shipped);

test('the installed library is the version the patch was written for, patched by the install step', () => {
  const installed = fs.readFileSync(path.join(path.dirname(require.resolve('expo-share-intent/package.json')), 'android/src/main/java/expo/modules/shareintent/ExpoShareIntentModule.kt'), 'utf8');
  expect(installed).toBe(out);
});

test('patching twice changes nothing, and a source without the expected lines stops the build', () => {
  expect(patchShareModule(out)).toBe(out);
  expect(() => patchShareModule('class ExpoShareIntentModule')).toThrow(/patchShareLibrary/);
});

test('a file shared from internal storage is copied for the app, not handed over as a path it cannot read', () => {
  expect(shipped).toContain('Environment.getExternalStorageDirectory().toString() + "/" + split[1]');
  expect(out).not.toContain('Environment.getExternalStorageDirectory().toString() + "/" + split[1]');
});

test('media documents are copied from their own address', () => {
  expect(out).toMatch(/isMediaDocument\(uri\)\) \{\n.*RFE.*\n\s*return getDataColumn\(uri, null, null\)/);
});

test('each copy gets its own folder and a failed copy leaves nothing behind', () => {
  expect(out).toContain('"rfe-shared/" + java.util.UUID.randomUUID()');
  expect(out).toContain('folder.deleteRecursively()');
  expect(out).not.toContain('FileOutputStream(targetFile)');
});

test('files are copied off the main thread, once each', () => {
  expect(out).toContain('rfeShareCopies.execute');
  expect(out.match(/instance\?\.getAbsolutePath\(uri\)/g)).toHaveLength(2);
});
