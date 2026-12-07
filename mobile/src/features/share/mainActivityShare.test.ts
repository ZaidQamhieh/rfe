const { keepSharedTextFiles } = jest.requireActual<{ keepSharedTextFiles: (source: string) => string }>(
  '../../../plugins/withRfeAndroid',
);

/** The parts of the Expo template's MainActivity.kt the transform works on. */
const TEMPLATE = `package com.example.app

import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;

/** The body of the Kotlin function whose declaration starts with [header], up to its closing brace. */
function body(source: string, header: string): string {
  const start = source.indexOf(header);
  expect(start).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n  }', start));
}

test('a text file share is relabelled before the share library sees the intent, on launch and while running', () => {
  const out = keepSharedTextFiles(TEMPLATE);
  for (const [header, superCall] of [
    ['override fun onCreate(', 'super.onCreate(null)'],
    ['override fun onNewIntent(', 'super.onNewIntent(intent)'],
  ]) {
    const text = body(out, header);
    expect(text).toContain(superCall);
    // The library reads the intent inside the super call, so the relabel must come first.
    expect(text.indexOf('keepSharedTextFile(intent)')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('keepSharedTextFile(intent)')).toBeLessThan(text.indexOf(superCall));
  }
});

test('a share the library cannot read is dropped instead of closing the running app', () => {
  const text = body(keepSharedTextFiles(TEMPLATE), 'override fun onNewIntent(');
  // The library throws on a shared file whose URI gives no row (a revoked or vanished file).
  expect(text).toMatch(/try \{\s*super\.onNewIntent\(intent\)\s*\} catch \(e: RuntimeException\)/);
});

test('only a text/plain share that carries a file is relabelled, keeping its data', () => {
  const helper = body(keepSharedTextFiles(TEMPLATE), 'private fun keepSharedTextFile(');
  expect(helper).toContain('Intent.ACTION_SEND');
  expect(helper).toContain('Intent.ACTION_SEND_MULTIPLE');
  expect(helper).toContain('startsWith("text/plain")');
  expect(helper).toContain('hasExtra(Intent.EXTRA_STREAM)');
  // setType alone would erase the intent's data.
  expect(helper).toContain('setDataAndType(intent.data, "application/octet-stream")');
});

test('Intent is imported once and a second run changes nothing', () => {
  const out = keepSharedTextFiles(TEMPLATE);
  expect(out.match(/^import android\.content\.Intent$/gm)).toHaveLength(1);
  expect(keepSharedTextFiles(out)).toBe(out);
});

test('an existing onNewIntent gets the relabel instead of a second override', () => {
  const withOwn = TEMPLATE.replace(
    '  override fun getMainComponentName',
    '  override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n  }\n\n  override fun getMainComponentName',
  );
  const out = keepSharedTextFiles(withOwn);
  expect(out.match(/override fun onNewIntent\(/g)).toHaveLength(1);
  const text = body(out, 'override fun onNewIntent(');
  expect(text.indexOf('keepSharedTextFile(intent)')).toBeLessThan(text.indexOf('super.onNewIntent(intent)'));
});

test('a MainActivity without the expected onCreate stops the prebuild', () => {
  expect(() => keepSharedTextFiles('package x\n\nclass MainActivity\n')).toThrow('withRfeAndroid');
});

test('the helper drops a share whose content URI gives no row, so a cold start cannot crash on it', () => {
  const text = keepSharedTextFiles(TEMPLATE);
  expect(text).toContain('sharedStreamReadable(intent)');
  expect(text).toContain('moveToFirst()');
  expect(text).toContain('intent.removeExtra(Intent.EXTRA_STREAM)');
  expect(text.indexOf('keepSharedTextFile(intent)')).toBeLessThan(text.indexOf('super.onCreate('));
});
