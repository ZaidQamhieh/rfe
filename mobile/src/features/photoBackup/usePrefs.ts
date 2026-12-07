import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { DEFAULT_PREFS, type PhotoBackupPrefs } from './photoBackupLogic';
import { photoBackupStore } from './photoBackupService';

/** The saved choices, read again each time the page comes into view (another backup page may have changed them). */
export function usePrefs() {
  const [prefs, setPrefs] = useState<PhotoBackupPrefs>(DEFAULT_PREFS);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => {
    try {
      setPrefs(await photoBackupStore.load());
    } catch {
      // Show the defaults rather than a page that loads forever.
    }
    setLoaded(true);
  }, []);
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  function update(patch: Partial<PhotoBackupPrefs>, base: PhotoBackupPrefs = prefs) {
    const next = { ...base, ...patch };
    setPrefs(next);
    return photoBackupStore.save(next);
  }
  return { prefs, setPrefs, loaded, update, reload };
}
