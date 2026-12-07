import { PermissionsAndroid, Platform } from 'react-native';

import { Group, SectionLabel, Segmented, useToast } from '../../../design/components';
import { t } from '../../../i18n';
import { ensureBackgroundTask } from '../../background/backgroundTask';
import { BackupPage, Block, Note, SwitchRow } from '../parts';
import type { PhotoBackupPrefs } from '../photoBackupLogic';
import { requestPhotoAccess } from '../photoBackupService';
import { usePrefs } from '../usePrefs';
import { AlbumList } from './AlbumList';

export function AlbumsPage() {
  const { prefs, loaded, update } = usePrefs();
  if (!loaded) return null;
  return (
    <BackupPage>
      <AlbumList prefs={prefs} update={update} />
    </BackupPage>
  );
}

const EVERY = [0, 1, 6, 24] as const;
const BATTERY = [0, 20, 50] as const;

export function WhenPage() {
  const { prefs, loaded, update } = usePrefs();
  if (!loaded) return null;

  /** Saves, then registers the background job again so a new interval takes effect. */
  async function schedule(patch: Partial<PhotoBackupPrefs>) {
    await update(patch);
    await ensureBackgroundTask();
  }

  return (
    <BackupPage>
      <Group>
        <SwitchRow title={t('onlyOnWifi')} subtitle={t('pbWifiOffNote')} value={prefs.wifiOnly} onChange={(v) => void update({ wifiOnly: v })} />
        <SwitchRow title={t('onlyWhileCharging')} value={prefs.chargingOnly} onChange={(v) => void update({ chargingOnly: v })} />
      </Group>
      <Block>
        <SectionLabel title={t('pbRunAutomatically')} />
        <Segmented
          options={[t('pbOff'), t('pbHourly'), t('pbSixHours'), t('pbDaily')]}
          selectedIndex={prefs.scheduled ? EVERY.indexOf(prefs.everyHours) : 0}
          onChange={(i) => {
            const hours = EVERY[i];
            void schedule(hours === 0 ? { scheduled: false } : { scheduled: true, everyHours: hours });
          }}
        />
      </Block>
      <Block>
        <SectionLabel title={t('pbStopBelow')} />
        <Segmented options={[t('pbNever'), t('pbPercent20'), t('pbPercent50')]} selectedIndex={BATTERY.indexOf(prefs.batteryMin)} onChange={(i) => void update({ batteryMin: BATTERY[i] })} />
      </Block>
    </BackupPage>
  );
}

export function IncludePage() {
  const toast = useToast();
  const { prefs, loaded, update } = usePrefs();
  if (!loaded) return null;

  async function setVideos(on: boolean) {
    if (on && !(await requestPhotoAccess(true))) return void toast.error(t('backupStatusPhotoAccessOff'));
    await update({ includeVideos: on });
  }

  return (
    <BackupPage>
      <Group>
        {/* One of the two always stays on: a backup of nothing would report itself up to date. */}
        <SwitchRow title={t('pbPhotos')} value={prefs.includePhotos} disabled={prefs.includePhotos && !prefs.includeVideos} onChange={(v) => void update({ includePhotos: v })} />
        <SwitchRow title={t('pbVideos')} subtitle={t('pbVideosNote')} value={prefs.includeVideos} disabled={prefs.includeVideos && !prefs.includePhotos} onChange={(v) => void setVideos(v)} />
      </Group>
      <Group>
        <SwitchRow title={t('pbSkipScreenshots')} subtitle={t('pbSkipScreenshotsNote')} value={prefs.skipScreenshots} onChange={(v) => void update({ skipScreenshots: v })} />
        <SwitchRow title={t('pbSkipExisting')} subtitle={t('pbSkipExistingNote')} value={prefs.skipExisting} onChange={(v) => void update({ skipExisting: v })} />
      </Group>
      <Note text={t('pbOriginalQuality')} />
    </BackupPage>
  );
}

/** Android 13 asks before an app may notify; older versions allow it from the start. */
async function mayNotify(): Promise<boolean> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return true;
  return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) === PermissionsAndroid.RESULTS.GRANTED;
}

export function NotificationsPage() {
  const toast = useToast();
  const { prefs, loaded, update } = usePrefs();
  if (!loaded) return null;

  async function set(key: 'notifyDone' | 'notifyFail' | 'weeklySummary', on: boolean) {
    if (on && !(await mayNotify())) return void toast.error(t('pbNotificationsOff'));
    await update({ [key]: on });
  }

  return (
    <BackupPage>
      <Group>
        <SwitchRow title={t('pbWhenFinishes')} value={prefs.notifyDone} onChange={(v) => void set('notifyDone', v)} />
        <SwitchRow title={t('pbWhenFails')} subtitle={t('pbWhenFailsNote')} value={prefs.notifyFail} onChange={(v) => void set('notifyFail', v)} />
        <SwitchRow title={t('pbWeekly')} subtitle={t('pbWeeklyNote')} value={prefs.weeklySummary} onChange={(v) => void set('weeklySummary', v)} />
      </Group>
    </BackupPage>
  );
}
