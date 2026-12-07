import { File } from 'expo-file-system';

/** The folder the patched share library copies shared files into, one subfolder per file. */
const SHARE_COPIES = '/rfe-shared/';

/** Deletes the cache copies of [files] that nothing will upload. A copy already moved away or removed is ignored. */
export function discardShareCopies(files: readonly { uri: string }[]): void {
  for (const f of files) {
    if (!f.uri.includes(SHARE_COPIES)) continue;
    try {
      new File(f.uri).parentDirectory.delete();
    } catch {
      // Already gone.
    }
  }
}
