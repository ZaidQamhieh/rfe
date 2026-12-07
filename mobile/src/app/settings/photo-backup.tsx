import { Stack, useRouter } from 'expo-router';
import { ignoreError } from '../../core/log';
import { MoreVertical } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';

import { Button, Emoji, Group, Menu, Pressable, Ring, Text, useDialogs, useToast, type RingTone } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { t } from '../../i18n';
import { transfers } from '../../core/native';
import { humanizeError } from '../../core/humanizeError';
import { useHosts } from '../../features/hosts/useHosts';
import { PauseSheet } from '../../features/photoBackup/PauseSheet';
import { BackupPage, Hero, LinkRow, Primary } from '../../features/photoBackup/parts';
import { assetIdFromTransferId, defaultBackupHostId, type PauseChoice } from '../../features/photoBackup/photoBackupLogic';
import { countedUploadIds, pauseBackup, photoBackupStore, requestPhotoAccess, resetPhotoBackupRecord, resumeBackup, runPhotoBackup, type BackupResult } from '../../features/photoBackup/photoBackupService';
import { backupStatus, type BackupStatus } from '../../features/photoBackup/photoBackupStatus';
import { useBackupHostStates } from '../../features/photoBackup/useBackupHostStates';
import { useComputerReached } from '../../features/photoBackup/useComputerReached';
import { usePrefs } from '../../features/photoBackup/usePrefs';
import { clockTime } from '../../features/photoBackup/when';

/** Delay before the backed-up count is re-read after an upload finishes. */
const COUNT_REFRESH_DELAY_MS = 400;
const FINISHED_UPLOAD_STATES: ReadonlySet<string> = new Set(['DONE', 'FAILED', 'CANCELLED']);
const HERO_EMOJI = 64;

type Action = { label: string; onPress: () => void };

export default function PhotoBackup() {
  const c = useScheme();
  const toast = useToast();
  const dialogs = useDialogs();
  const hosts = useHosts();
  const router = useRouter();
  const { prefs, loaded, update } = usePrefs();
  const [backedUp, setBackedUp] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pausing, setPausing] = useState(false);
  // What the latest run or permission request ended with, and how many of its photos are still uploading: the hero reads both.
  const [last, setLast] = useState<BackupResult | null>(null);
  const [pending, setPending] = useState(0);
  const [total, setTotal] = useState(0);

  // The count belongs to the chosen computer: picking another one shows what reached that one (nothing yet).
  const hostId = prefs.hostId;
  const refreshCount = useCallback(() => void photoBackupStore.doneCountFor(hostId).then(setBackedUp), [hostId]);
  useEffect(refreshCount, [refreshCount]);

  // Uploads still going from an earlier visit (or from set-up) are shown as under way, so they can be paused.
  useEffect(() => {
    void transfers.list().then((records) => {
      const going = records.filter((r) => r.direction === 'UPLOAD' && assetIdFromTransferId(r.id) !== null && (r.state === 'RUNNING' || r.state === 'QUEUED'));
      if (going.length === 0) return;
      // No ids are followed for these, so any backup upload that ends counts one down.
      setLast((l) => (l?.kind === 'permissionDenied' ? l : null));
      setPending((n) => n || going.length);
      setTotal((n) => n || going.length);
    }, ignoreError('photo backup: uploads under way'));
  }, []);

  // Once the computers have been checked, "Back up to" names a connected one rather than a stale saved choice.
  const hostStates = useBackupHostStates(hosts);
  const settledHost = useRef(false);
  // Uploads that ended, by transfer id: a small one can end before its run returns.
  const finished = useRef(new Set<string>());
  /** The uploads of the run on screen; empty when it names none, and then any backup upload counts. */
  const following = useRef(new Set<string>());
  const reached = useComputerReached(hosts?.find((h) => h.id === prefs.hostId));
  useEffect(() => {
    if (!loaded || !hostStates || settledHost.current) return;
    settledHost.current = true;
    const id = defaultBackupHostId(prefs.hostId, hostStates);
    if (id && id !== prefs.hostId) void update({ hostId: id });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, on the first complete check
  }, [loaded, hostStates]);

  // Uploads finish after the run returns, so keep the count in step with them.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = transfers.subscribe((r) => {
      if (assetIdFromTransferId(r.id) !== null && FINISHED_UPLOAD_STATES.has(r.state) && !finished.current.has(r.id)) {
        finished.current.add(r.id);
        if (following.current.size > 0 && !following.current.has(r.id)) return;
        setPending((n) => Math.max(0, n - 1));
      }
      // A photo the computer already had ends as FAILED and counts too.
      if (r.state !== 'DONE' && r.state !== 'FAILED') return;
      clearTimeout(timer);
      timer = setTimeout(refreshCount, COUNT_REFRESH_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [refreshCount]);

  const fail = (e: unknown) => toast.error(t('backupFailed', { error: humanizeError(e) }));

  /** Records that photo access was refused: the hero shows it with an Open settings action, and a toast echoes it. */
  function photoAccessRefused() {
    setLast({ kind: 'permissionDenied' });
    toast.error(t('backupStatusPhotoAccessOff'));
  }

  async function turnOn() {
    if (!(await requestPhotoAccess(prefs.includeVideos))) return photoAccessRefused();
    setLast((l) => (l?.kind === 'permissionDenied' ? null : l));
    await update({ enabled: true });
  }

  /** Follows a run: keeps its result for the hero, and offers to go past a Wi-Fi or charging limit once. */
  async function follow(run: () => Promise<BackupResult>) {
    setBusy(true);
    finished.current.clear();
    following.current = new Set();
    try {
      const result = await run();
      const inFlight = result.kind === 'enqueued' || result.kind === 'waiting' ? result.count : 0;
      setLast(result);
      following.current = new Set(inFlight > 0 ? countedUploadIds(result.kind === 'waiting' ? 'waiting' : 'queued') : []);
      const ended = [...finished.current].filter((id) => following.current.size === 0 || following.current.has(id)).length;
      setPending(Math.max(0, inFlight - ended));
      setTotal(inFlight);
      if (result.kind === 'skipped' && (result.reason === 'wifi' || result.reason === 'charging')) {
        const reason = result.reason;
        const once = await dialogs.confirm({
          title: t('pbCantStartTitle'),
          description: t(reason === 'wifi' ? 'backupWaitingWifi' : 'backupWaitingCharging'),
          confirmLabel: t(reason === 'wifi' ? 'pbCopyMobileOnce' : 'pbCopyNowAnyway'),
          cancelLabel: t('pbNotNow'),
        });
        if (once) await follow(() => runPhotoBackup({ once: reason }));
        return;
      }
      // The toast is a short echo of the hero's heading.
      const s = statusFor(result, inFlight);
      const text = result.kind === 'upToDate' ? t('alreadyUpToDate') : t(s.headline.key, s.headline.params);
      if (s.tone === 'attention') toast.error(text);
      else toast.success(text);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      refreshCount();
    }
  }
  const backUpNow = () => void follow(() => runPhotoBackup());

  const computer = hosts?.find((h) => h.id === prefs.hostId)?.label ?? '';

  function statusFor(result: BackupResult | null, inFlight: number): BackupStatus {
    return backupStatus({ hostChosen: prefs.hostId !== null, enabled: prefs.enabled, computer, backedUp, pending: inFlight, last: result, reached });
  }

  async function pause(choice: PauseChoice) {
    setPausing(false);
    try {
      await pauseBackup(choice);
      await update({}, await photoBackupStore.load());
    } catch (e) {
      fail(e);
    }
  }

  async function resume() {
    await follow(resumeBackup);
    await update({}, await photoBackupStore.load());
  }

  async function resetRecord() {
    const ok = await dialogs.confirm({ title: t('resetBackupConfirmTitle'), description: t('resetBackupConfirmBody'), confirmLabel: t('resetButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    await resetPhotoBackupRecord();
    setLast(null);
    setPending(0);
    refreshCount();
    toast.info(t('backupRecordCleared'));
  }

  const menu = (
    <Menu
      accessibilityLabel={t('moreOptionsLabel')}
      trigger={<MoreVertical size={22} color={c.onSurface} />}
      items={[
        ...(prefs.enabled ? [{ label: t('pbTurnOff'), onPress: () => void update({ enabled: false }) }] : []),
        { label: t('resetBackupRecord'), destructive: true, onPress: () => void resetRecord() },
      ]}
    />
  );

  if (!loaded || !hosts) return null;
  const chosen = hosts.some((h) => h.id === prefs.hostId);
  const status = statusFor(last, pending);
  const pausedUntil = typeof prefs.pause === 'object' && prefs.pause !== null ? prefs.pause.until : null;
  // eslint-disable-next-line react-hooks/purity -- a pause that has run out only needs to be right when the page draws
  const paused = prefs.enabled && prefs.pause !== null && (pausedUntil === null || pausedUntil > Date.now());
  const running = status.state === 'running' || status.state === 'stillUploading';

  let heading = t(status.headline.key, status.headline.params);
  let line = status.detail ? t(status.detail.key, status.detail.params) : undefined;
  let action: Action = { label: t('backUpNow'), onPress: backUpNow };
  let tone: RingTone = status.tone === 'attention' ? 'stop' : status.tone === 'ok' ? 'go' : 'ink';

  if (!chosen) {
    heading = t('pbNotSetUp');
    line = t('pbNotSetUpLine');
    tone = 'ink';
    action = hosts.length === 0 ? { label: t('photoBackupSetupAddComputer'), onPress: () => router.push('/pair') } : { label: t('photoBackupSetupButton'), onPress: () => router.push('/settings/backup/setup') };
  } else if (status.state === 'permissionDenied') {
    action = { label: t('openSettingsButton'), onPress: () => void Linking.openSettings().catch(fail) };
  } else if (!prefs.enabled) {
    heading = t('pbOffTitle');
    line = t('enableBackupFirst');
    tone = 'ink';
    action = { label: t('pbTurnOn'), onPress: () => void turnOn().catch(fail) };
  } else if (paused) {
    heading = pausedUntil === null ? t('pbPaused') : t('pbPausedUntil', { time: clockTime(pausedUntil) });
    line = prefs.pause === 'wifi' ? t('pbResumesOnWifi') : pausedUntil === null ? t('pbUntilYouStart') : t('pbResumesAt', { time: clockTime(pausedUntil) });
    tone = 'ink';
    action = { label: t('pbResumeNow'), onPress: () => void resume() };
  } else if (running) {
    action = { label: t('pbPause'), onPress: () => setPausing(true) };
  } else if (status.action === 'tryAgain') {
    action = { label: t('tryAgainButton'), onPress: backUpNow };
  } else if (status.state === 'notAccepted') {
    action = { label: t('pbSeeWhich'), onPress: () => router.push('/settings/backup/history') };
  } else if (status.state === 'albumsGone') {
    action = { label: t('pbChooseAlbums'), onPress: () => router.push('/settings/backup/albums') };
  } else if (status.state === 'phoneRemoved') {
    action = { label: t('photoBackupSetupAddComputer'), onPress: () => router.push('/pair') };
  }

  const sent = Math.max(0, total - pending);
  const percent = running ? (total > 0 ? Math.round((sent / total) * 100) : 0) : !chosen || !prefs.enabled ? undefined : 100;
  const showCount = !running && !paused && chosen && prefs.enabled && status.state === 'upToDate';
  const ring = (
    <Ring percent={percent} tone={tone} paused={paused} label={heading}>
      {running ? (
        <>
          <Text style={LumenType.ringFigure}>{t('trPercent', { percent: percent ?? 0 })}</Text>
          <Text muted style={LumenType.note}>{t('pbOfCount', { done: sent, total })}</Text>
        </>
      ) : showCount ? (
        <>
          <Text style={LumenType.ringFigure}>{String(backedUp)}</Text>
          <Text muted style={LumenType.note}>{t('pbBackedUpWord')}</Text>
        </>
      ) : (
        <Emoji name="image" size={HERO_EMOJI} />
      )}
    </Ring>
  );

  const albumsValue = prefs.albumIds.length === 0 ? t('allPhotos') : t('albumsSelected', { count: prefs.albumIds.length });
  const whatValue = [prefs.includePhotos ? t('pbPhotos') : null, prefs.includeVideos ? t('pbVideos') : null].filter(Boolean).join(', ');
  const whenValue = [prefs.wifiOnly ? t('onlyOnWifi') : t('pbAnyNetwork'), prefs.chargingOnly ? t('onlyWhileCharging') : null].filter(Boolean).join(' · ');
  return (
    <BackupPage>
      <Stack.Screen options={{ title: t('photoBackupTitle'), headerTitleAlign: 'center', headerRight: chosen ? () => menu : undefined }} />
      <Hero heading={heading} line={line} alert={status.tone === 'attention'}>
        {running ? (
          <Pressable accessibilityLabel={t('pbSeeProgress')} onPress={() => router.push('/settings/backup/copying')}>{ring}</Pressable>
        ) : (
          ring
        )}
      </Hero>
      <Primary>
        <Button size="lg" label={action.label} busy={busy} onPress={action.onPress} />
      </Primary>
      {chosen ? (
        <>
          <Group>
            <LinkRow emoji="monitor" title={t('backUpTo')} subtitle={prefs.deviceName ? t('pbComputerFolder', { computer, folder: prefs.deviceName }) : computer} onPress={() => router.push('/settings/backup/dest')} />
            <LinkRow emoji="image" title={t('pbAlbums')} subtitle={albumsValue} onPress={() => router.push('/settings/backup/albums')} />
            <LinkRow emoji="folder" title={t('pbWhatToCopy')} subtitle={whatValue} onPress={() => router.push('/settings/backup/include')} />
            <LinkRow emoji="phone" title={t('pbWhen')} subtitle={whenValue} onPress={() => router.push('/settings/backup/when')} />
          </Group>
          <Group>
            <LinkRow emoji="trash" title={t('pbFreeUpSpace')} onPress={() => router.push('/settings/backup/free')} />
            <LinkRow emoji="info" title={t('pbNotifications')} onPress={() => router.push('/settings/backup/notifications')} />
            <LinkRow emoji="inbox" title={t('pbHistory')} subtitle={backedUp === 0 ? t('noPhotosBackedUp') : t('photosBackedUp', { count: backedUp })} onPress={() => router.push('/settings/backup/history')} />
          </Group>
        </>
      ) : null}
      <PauseSheet visible={pausing} onClose={() => setPausing(false)} onPick={(choice) => void pause(choice)} />
    </BackupPage>
  );
}
