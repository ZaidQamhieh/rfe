import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { isUserCancel } from '../../core/userCancel';
import { isOffline } from '../../core/reachability';
import { humanizeError } from '../../core/humanizeError';
import { useToast } from '../../design/components';
import { t } from '../../i18n';
import { openEntryWith, shareEntries, shareEntry } from './externalFiles';

/** Share and "Open with" for one host's files, with the Flutter app's progress and failure toasts. */
export function useExternalActions(host: Host) {
  const toast = useToast();
  const run = async (entry: Entry, preparing: string, failed: string, action: (h: Host, e: Entry) => Promise<boolean>) => {
    toast.info(preparing);
    try {
      if (!(await action(host, entry))) toast.error(failed);
    } catch (e) {
      // A hand-off the person cancelled is not a failure to report.
      // Offline, say so instead of only "could not".
      if (!isUserCancel(e)) toast.error(isOffline(host.id) ? humanizeError(e) : failed);
    }
  };
  const shareAll = async (entries: Entry[]) => {
    const name = entries.length === 1 ? entries[0].name : t('nFiles', { count: entries.length });
    await run(entries[0], t('preparingToShare', { name }), t('couldNotShare', { name }), (h) => shareEntries(h, entries));
  };
  return {
    shareAll,
    share: (entry: Entry) => run(entry, t('preparingToShare', { name: entry.name }), t('couldNotShare', { name: entry.name }), shareEntry),
    openWith: (entry: Entry) => run(entry, t('preparingToOpen', { name: entry.name }), t('couldNotOpen', { name: entry.name }), openEntryWith),
  };
}
