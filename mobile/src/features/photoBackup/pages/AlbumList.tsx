import { useEffect, useState } from 'react';

import { Group, Text, useToast } from '../../../design/components';
import { humanizeError } from '../../../core/humanizeError';
import { t } from '../../../i18n';
import { Block, RowEmoji, SwitchRow, Thumb } from '../parts';
import type { PhotoBackupPrefs } from '../photoBackupLogic';
import { listAlbums, requestPhotoAccess, type AlbumDetail } from '../photoBackupService';

/** "All photos", or the albums switched on one by one. An empty choice means every album, new ones too. */
export function AlbumList({ prefs, update }: { prefs: PhotoBackupPrefs; update: (patch: Partial<PhotoBackupPrefs>) => Promise<void> }) {
  const toast = useToast();
  const [albums, setAlbums] = useState<AlbumDetail[] | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        if (!(await requestPhotoAccess(prefs.includeVideos))) return live ? setDenied(true) : undefined;
        const list = await listAlbums();
        if (!live) return;
        setAlbums(list);
        // An album deleted on the phone must not stay in the count.
        const present = new Set(list.map((a) => a.id));
        const kept = prefs.albumIds.filter((id) => present.has(id));
        if (kept.length !== prefs.albumIds.length) await update({ albumIds: kept });
      } catch (e) {
        toast.error(t('backupFailed', { error: humanizeError(e) }));
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the albums are read once, when the list opens
  }, []);

  const all = prefs.albumIds.length === 0;
  function toggle(id: string) {
    const set = new Set(prefs.albumIds);
    if (!set.delete(id)) set.add(id);
    void update({ albumIds: [...set] });
  }

  return (
    <>
      <Group>
        <SwitchRow lead={<RowEmoji name="image" />} title={t('allPhotos')} subtitle={t('pbAllPhotosNote')} value={all} onChange={(on) => void update({ albumIds: on ? [] : (albums ?? []).map((a) => a.id) })} />
      </Group>
      {denied ? (
        <Block>
          <Text accessibilityRole="alert">{t('backupStatusPhotoAccessOff')}</Text>
        </Block>
      ) : null}
      {albums && albums.length > 0 ? (
        <Group title={t('pbOrChoose')}>
          {albums.map((a) => (
            <SwitchRow key={a.id} lead={<Thumb uri={a.thumb} />} title={a.title} subtitle={t('albumPhotoCount', { count: a.count })} value={prefs.albumIds.includes(a.id)} onChange={() => toggle(a.id)} />
          ))}
        </Group>
      ) : null}
    </>
  );
}
