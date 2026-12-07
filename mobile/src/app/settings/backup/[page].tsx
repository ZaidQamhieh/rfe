import { Redirect, Stack, useLocalSearchParams } from 'expo-router';

import { AlbumsPage, IncludePage, NotificationsPage, WhenPage } from '../../../features/photoBackup/pages/ChoicePages';
import { CopyingPage } from '../../../features/photoBackup/pages/CopyingPage';
import { DestPage } from '../../../features/photoBackup/pages/DestPage';
import { FreePage } from '../../../features/photoBackup/pages/FreePage';
import { HistoryPage } from '../../../features/photoBackup/pages/HistoryPage';
import { SetupPage } from '../../../features/photoBackup/pages/SetupPage';
import { t, type StringKey } from '../../../i18n';

const PAGES: Record<string, { title: StringKey; Page: () => React.ReactNode }> = {
  dest: { title: 'backUpTo', Page: DestPage },
  albums: { title: 'pbAlbums', Page: AlbumsPage },
  when: { title: 'pbWhen', Page: WhenPage },
  include: { title: 'pbWhatToCopy', Page: IncludePage },
  copying: { title: 'pbCopying', Page: CopyingPage },
  history: { title: 'pbHistory', Page: HistoryPage },
  free: { title: 'pbFreeUpSpace', Page: FreePage },
  notifications: { title: 'pbNotifications', Page: NotificationsPage },
  setup: { title: 'photoBackupTitle', Page: SetupPage },
};

/** The photo backup sub-pages. */
export default function BackupSubPage() {
  const { page } = useLocalSearchParams<{ page: string }>();
  const entry = PAGES[page];
  if (!entry) return <Redirect href="/settings/photo-backup" />;
  return (
    <>
      <Stack.Screen options={{ title: t(entry.title), headerTitleAlign: 'center' }} />
      <entry.Page />
    </>
  );
}
