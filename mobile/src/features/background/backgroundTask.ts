import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { notifyUser, transfers } from '../../core/native';
import { t } from '../../i18n';
import { keyValue } from '../../services';
import { sleep } from '../../core/sleep';
import { assetIdFromTransferId, dayKey, isRunDue } from '../photoBackup/photoBackupLogic';
import { onWifi, photoBackupStore, runPhotoBackup, watchPhotoBackup } from '../photoBackup/photoBackupService';
import { sessionUpdateCheck } from '../update/useUpdate';
import { runBackgroundWork, type BackgroundReport } from './backgroundWork';

const BACKGROUND_TASK = 'rfe-background';

/** Roughly how often the system may run the job (WorkManager treats it as a minimum; six hours is the Flutter update-check cadence). */
const INTERVAL_MINUTES = 6 * 60;
/** The interval the job is registered with, so a change of the backup interval registers it again. */
const INTERVAL_KEY = 'rfe_background_interval';
const UPDATE_CHECK_KEY = 'rfe_background_update_check';
const STOP_NOTIFIED_KEY = 'rfe_backup_stop_notified';
const SUNDAY = 0;
/** The weekly summary goes out from this hour on Sunday. */
const SUMMARY_HOUR = 18;
/** How often the upload wait re-checks whether photo uploads are still running, in ms. */
const UPLOAD_POLL_MS = 2_000;
/** Pause after the job's work so the last completion event reaches the watcher before it is removed, in ms. */
const WATCHER_SETTLE_MS = 500;

const photoUploadsActive = async () => (await transfers.list()).some((r) => r.direction === 'UPLOAD' && assetIdFromTransferId(r.id) !== null && (r.state === 'RUNNING' || r.state === 'QUEUED'));

async function waitForPhotoUploads(budgetMs: number): Promise<void> {
  const end = Date.now() + budgetMs;
  while (Date.now() < end && (await photoUploadsActive())) await sleep(UPLOAD_POLL_MS);
}

// Defined at module load, which the app's entry file (index.js) imports before the router: the headless run that
// WorkManager starts evaluates only the entry, so the task must be defined there.
TaskManager.defineTask(BACKGROUND_TASK, async () => {
  // Finished uploads are recorded as backed up by this watcher, which normally lives in the root layout.
  const stopWatching = watchPhotoBackup();
  try {
    const report = await runBackgroundWork({
      photoBackupScheduled: async () => {
        const p = await photoBackupStore.load();
        // A pause that has run out is ended by a run, scheduled backups or not.
        if (p.enabled && p.pause && p.pause !== 'manual' && (p.pause === 'wifi' ? await onWifi() : p.pause.until <= Date.now())) return true;
        return p.enabled && p.scheduled && isRunDue(await photoBackupStore.lastRun(), Date.now(), p.everyHours);
      },
      runPhotoBackup: () => runPhotoBackup({ interactive: false }),
      waitForPhotoUploads,
      // The job may run hourly for photos; the update check keeps its own six hours.
      updateCheck: async () => {
        if (!isRunDue(Number(await keyValue.get(UPDATE_CHECK_KEY)) || 0, Date.now(), INTERVAL_MINUTES / 60)) return;
        await keyValue.set(UPDATE_CHECK_KEY, String(Date.now()));
        await sessionUpdateCheck();
      },
    });
    await reportRun(report);
    // eslint-disable-next-line no-console -- the only trace of a run with no screen
    console.log('[rfe-background]', JSON.stringify(report));
    // Let the last completion event reach the watcher before it is removed.
    await sleep(WATCHER_SETTLE_MS);
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    // eslint-disable-next-line no-console -- see above
    console.log('[rfe-background] failed', String(e));
    return BackgroundTask.BackgroundTaskResult.Failed;
  } finally {
    stopWatching();
  }
});

/** The notifications a scheduled run owes: a problem that stopped it, and on Sunday evening what the week copied. */
async function reportRun(report: BackgroundReport): Promise<void> {
  const prefs = await photoBackupStore.load();
  const { photos } = report;
  const stopped = typeof photos !== 'string' && (photos.kind === 'refused' || photos.kind === 'albumsGone' || (photos.kind === 'skipped' && (photos.reason === 'unreachable' || photos.reason === 'refused')));
  const now = new Date();
  // A computer that is off is tried again at every wake; say so once a day.
  if (stopped && prefs.notifyFail && (await keyValue.get(STOP_NOTIFIED_KEY)) !== dayKey(now)) {
    await keyValue.set(STOP_NOTIFIED_KEY, dayKey(now));
    await notifyUser(t('photoBackupTitle'), t('pbNotifyStopped'), 'stopped');
  }
  if (!prefs.weeklySummary || now.getDay() !== SUNDAY || now.getHours() < SUMMARY_HOUR || (await photoBackupStore.weeklySent()) === dayKey(now)) return;
  const history = await photoBackupStore.history();
  let count = 0;
  for (let i = 0; i < 7; i++) {
    const day = history[dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i))];
    if (day) count += day.photos + day.videos;
  }
  await photoBackupStore.setWeeklySent(dayKey(now));
  await notifyUser(t('photoBackupTitle'), t('pbNotifyWeekly', { count }), 'weekly');
}

/** Registers the periodic job (idempotent; the system keeps it across restarts). Best effort: an OEM quirk must not block startup. */
export async function ensureBackgroundTask(): Promise<void> {
  try {
    if ((await BackgroundTask.getStatusAsync()) !== BackgroundTask.BackgroundTaskStatus.Available) return;
    const prefs = await photoBackupStore.load();
    const minutes = prefs.scheduled && prefs.everyHours === 1 ? 60 : INTERVAL_MINUTES;
    if (await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK)) {
      if ((Number(await keyValue.get(INTERVAL_KEY)) || INTERVAL_MINUTES) === minutes) return;
      await BackgroundTask.unregisterTaskAsync(BACKGROUND_TASK);
    }
    await BackgroundTask.registerTaskAsync(BACKGROUND_TASK, { minimumInterval: minutes });
    await keyValue.set(INTERVAL_KEY, String(minutes));
  } catch {
    // Not fatal: the once-per-launch update check and Back up now still work.
  }
}
