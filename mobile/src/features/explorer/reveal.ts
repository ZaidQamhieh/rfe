import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { usePreviewSession } from '../preview/session';
import { useActiveHost } from '../../state/activeHost';
import { parentPathOf } from './paths';

/** The one router method used; `useRouter()` satisfies it. */
type Dismiss = { dismissTo(href: string): void; push(href: string): void };

/**
 * Shows [entryPath]'s folder in the Files tab. With a known [rootPath] the open explorer keeps its root;
 * without one the host root view resolves which shared root contains the folder.
 */
export function revealInExplorer(router: Dismiss, host: Host, entryPath: string, rootPath?: string) {
  useActiveHost.getState().setActive({ host, health: null, rootPath, initialPath: parentPathOf(entryPath) });
  router.dismissTo('/files');
}

/**
 * A tapped search result: a file opens in the preview, so Back returns to the results; a folder is shown in the Files tab.
 */
export function openSearchResult(router: Dismiss, host: Host, entry: Entry, rootPath?: string) {
  if (entry.isDir) return revealInExplorer(router, host, entry.path, rootPath);
  usePreviewSession.getState().open({ host, entries: [entry], index: 0 });
  router.push('/preview');
}
