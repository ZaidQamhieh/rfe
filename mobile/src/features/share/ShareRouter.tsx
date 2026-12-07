import { useRouter } from 'expo-router';
import { useShareIntentContext } from 'expo-share-intent';
import { useEffect } from 'react';

import { useToast } from '../../design/components';
import { t } from '../../i18n';

/** Empty shares already reported: the library keeps such a value after a reset, so a remount must not repeat the notice. */
const reported = new WeakSet<object>();

/**
 * Opens the upload screen for a share that has files. A share with no files, including one the library found nothing
 * in, gets a "nothing to share" notice and is cleared. Does nothing when the app was opened without a share.
 */
export function ShareRouter() {
  const { hasShareIntent, shareIntent, resetShareIntent, error } = useShareIntentContext();
  const router = useRouter();
  const toast = useToast();
  const hasFiles = (shareIntent.files?.length ?? 0) > 0;
  // The library's messages when a file share arrived without its file, or its files could not be read.
  const unreadable = error?.startsWith('cannot read the shared files') ?? false;
  const missingFile = unreadable || (error?.startsWith('empty uri') ?? false);
  useEffect(() => {
    if (hasShareIntent && hasFiles) {
      router.push('/share');
      return;
    }
    // A received share always has a type, even with nothing in it; a launch without a share has none.
    const unreported = shareIntent.type !== null && !reported.has(shareIntent);
    if (!hasShareIntent && !missingFile && !unreported) return;
    reported.add(shareIntent);
    toast.info(t(unreadable ? 'shareReadFailed' : 'shareNothingBody'));
    resetShareIntent();
  }, [hasShareIntent, hasFiles, missingFile, unreadable, shareIntent, router, toast, resetShareIntent]);
  return null;
}
