import * as Battery from 'expo-battery';
import { Directory, File } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import { AppState } from 'react-native';

import { AgentApiError, HTTP_UNAUTHORIZED } from '../../core/api/agentClient';
import { ignoreError } from '../../core/log';
import { deviceIdNative, networkTransports, notifyUser, sha256File, transfers, type TransferRecord } from '../../core/native';
import { t } from '../../i18n';
import { clientForHost, hostStore, keyValue } from '../../services';
import { createUploadStagingDir, enqueueUploadTransfer } from '../transfers/enqueueUploads';
import { transferErrorMessage } from '../transfers/transferLogic';
import { albumsToScan, assetIdFromTransferId, assetKey, backupRemotePath, backupTransferId, classifyPrior, fromFileUri, MAX_STAGED_BYTES, isBackedUp, isBackupUpload, isFileStable, isInScope, isRefused, PhotoBackupStore, safeExtension, sanitizeSegment, singleFlight, stagingBudget, toFileUri, isPauseActive, pauseFor, MAX_VIDEO_BYTES, SCREENSHOTS_ALBUM, type DoneScope, type PauseChoice, type PhotoBackupPrefs } from './photoBackupLogic';

export const photoBackupStore = new PhotoBackupStore(keyValue);

export type BackupResult =
  | { kind: 'enqueued'; count: number }
  | { kind: 'upToDate' }
  | { kind: 'incomplete'; count: number }
  /** Nothing new started, but [count] photos are still queued or uploading. */
  | { kind: 'waiting'; count: number }
  /** [count] photos were refused by the computer; [reason] is the plain-language cause. */
  | { kind: 'refused'; count: number; reason: string }
  | { kind: 'disabled' | 'notConfigured' | 'permissionDenied' | 'serverNotConfigured' | 'albumsGone' }
  | { kind: 'skipped'; reason: 'wifi' | 'charging' | 'battery' | 'paused' | 'unreachable' | 'refused' | 'policy'; host?: string };

export type AlbumInfo = { id: string; title: string; count: number };

const ofType = (album: MediaLibrary.Album, type: MediaLibrary.MediaType) => new MediaLibrary.Query().album(album).eq(MediaLibrary.AssetField.MEDIA_TYPE, type).exe();
const imagesIn = (album: MediaLibrary.Album) => ofType(album, MediaLibrary.MediaType.IMAGE);

type Kinds = Pick<PhotoBackupPrefs, 'includePhotos' | 'includeVideos'>;
const permissions = (videos: boolean): MediaLibrary.GranularPermission[] => (videos ? ['photo', 'video'] : ['photo']);

export async function requestPhotoAccess(videos = false): Promise<boolean> {
  const p = await MediaLibrary.requestPermissionsAsync(false, permissions(videos));
  return p.granted;
}

/** The current photo permission without asking; a scheduled run has no screen to ask on. */
export async function hasPhotoAccess(videos = false): Promise<boolean> {
  return (await MediaLibrary.getPermissionsAsync(false, permissions(videos))).granted;
}

async function mediaIn(album: MediaLibrary.Album, kinds: Kinds): Promise<{ asset: MediaLibrary.Asset; video: boolean }[]> {
  const images = kinds.includePhotos ? (await imagesIn(album)).map((asset) => ({ asset, video: false })) : [];
  const videos = kinds.includeVideos ? (await ofType(album, MediaLibrary.MediaType.VIDEO)).map((asset) => ({ asset, video: true })) : [];
  return [...images, ...videos];
}

const albumTitle = (album: MediaLibrary.Album) => album.getTitle().catch(() => t('albumUnnamed'));

export type AlbumDetail = AlbumInfo & { thumb: string | null };

/** Device albums that hold at least one photo, with one of its photos as a picture. */
export async function listAlbums(): Promise<AlbumDetail[]> {
  const out: AlbumDetail[] = [];
  for (const album of await MediaLibrary.Album.getAll()) {
    try {
      const images = await imagesIn(album);
      const count = images.length;
      if (count === 0) continue;
      const thumb = await images[0].getUri().catch(() => null);
      // Files at the storage root sit in a bucket with no name, which getTitle rejects.
      const title = await album.getTitle().catch(() => t('albumUnnamed'));
      out.push({ id: album.id, title, count, thumb });
    } catch (e) {
      // An album that is gone from the device is left out; an error reading an album that is still there is raised.
      const stillThere = (await MediaLibrary.Album.getAll()).some((a) => a.id === album.id);
      if (stillThere) throw e;
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** The Wi-Fi and charging limits the owner chose to ignore for the uploads under way. Dropped when they end. */
const bypass = new Set<'wifi' | 'charging'>();
let runsInFlight = 0;
/** Raised by every pause, so a run already queuing notices and stops. */
let pauses = 0;

const backupUploadsActive = async () => (await transfers.list()).some((r) => isBackupUpload(r) && (r.state === 'RUNNING' || r.state === 'QUEUED'));

/** Runs one backup and records whether it was allowed to ask for photo access, so a caller that joins it can tell. */
const runPhotoBackupShared = singleFlight(async (o: { interactive: boolean }) => ({ result: await runPhotoBackupOnce(o), interactive: o.interactive }));

/**
 * A caller that joins a run already in flight gets that run's result. If that run was a background one that could
 * not ask for photo access and this caller can, it asks now instead of reporting the background run's refusal.
 */
export async function runPhotoBackup(o: { interactive?: boolean; once?: 'wifi' | 'charging' } = {}): Promise<BackupResult> {
  const interactive = o.interactive ?? true;
  // A limit ignored earlier does not carry into a new run once its uploads are gone.
  if (o.once) bypass.add(o.once);
  else if (bypass.size > 0 && !(await backupUploadsActive())) bypass.clear();
  runsInFlight++;
  let result: BackupResult;
  try {
    const first = await runPhotoBackupShared({ interactive });
    // Retry only a background run's refusal: an interactive run's denial is the owner's answer to the dialog just shown.
    result = first.result.kind === 'permissionDenied' && !first.interactive && interactive ? (await runPhotoBackupShared({ interactive })).result : first.result;
  } finally {
    runsInFlight--;
  }
  // Kept while the other limit is about to be asked about, or while there is something it applies to.
  const asking = result.kind === 'skipped' && (result.reason === 'wifi' || result.reason === 'charging');
  if (bypass.size > 0 && !asking && result.kind !== 'enqueued' && result.kind !== 'waiting' && !(await backupUploadsActive())) bypass.clear();
  return result;
}

export async function onWifi(): Promise<boolean> {
  const nets = await networkTransports();
  return nets.includes('wifi') || nets.includes('ethernet');
}

const charging = async () => {
  const s = await Battery.getBatteryStateAsync();
  return s === Battery.BatteryState.CHARGING || s === Battery.BatteryState.FULL;
};

/** The owner's pause, Wi-Fi, charging or battery choice that does not hold right now, or null when the backup may use the network. */
async function unmetConstraint(prefs: PhotoBackupPrefs): Promise<'wifi' | 'charging' | 'battery' | 'paused' | null> {
  if (prefs.pause && isPauseActive(prefs.pause, Date.now(), prefs.pause === 'wifi' && (await onWifi()))) return 'paused';
  if (prefs.wifiOnly && !bypass.has('wifi') && !(await onWifi())) return 'wifi';
  if (prefs.chargingOnly && !bypass.has('charging') && !(await charging())) return 'charging';
  // "Copy now anyway" unplugged covers the minimum battery level too: both are about running on battery.
  if (prefs.batteryMin && !bypass.has('charging') && !(await charging())) {
    const level = await Battery.getBatteryLevelAsync();
    if (level >= 0 && level * 100 < prefs.batteryMin) return 'battery';
  }
  return null;
}

/**
 * Backups the app paused because a constraint stopped holding, so the next run that finds it holding again lets them
 * go on. A backup the owner paused by hand is not in the held set and stays paused. Returns the ids it resumed.
 */
async function resumeHeldBackups(): Promise<Set<string>> {
  const held = await photoBackupStore.heldUploads();
  const resumed = new Set<string>();
  if (held.size === 0) return resumed;
  for (const r of await transfers.list()) {
    if (!isBackupUpload(r) || r.state !== 'PAUSED' || !held.has(r.id)) continue;
    // Released before the resume so a system pause that follows it can hold the upload again and keep that hold.
    await photoBackupStore.releaseUploads([r.id]);
    await transfers.resume(r.id);
    resumed.add(r.id);
  }
  // The rest are running again (the owner resumed them) or gone. One that is paused now was re-held by a system pause
  // during the loop above and stays held.
  const stillPaused = new Set((await transfers.list()).filter((r) => r.state === 'PAUSED').map((r) => r.id));
  await photoBackupStore.releaseUploads([...held].filter((id) => !resumed.has(id) && !stillPaused.has(id)));
  return resumed;
}

const CONSTRAINT_RECHECK_MS = 15_000;

type Found = { asset: MediaLibrary.Asset; video: boolean; album: string };

/** Every photo and video the choices include, once each, with the name of the first album it was found in. */
async function scanAssets(albums: MediaLibrary.Album[], prefs: PhotoBackupPrefs): Promise<Found[]> {
  const seen = new Set<string>();
  const excluded = new Set<string>();
  const out: Found[] = [];
  const kinds = { includePhotos: prefs.includePhotos !== false, includeVideos: !!prefs.includeVideos };
  for (const album of albums) {
    const title = prefs.skipScreenshots || prefs.layout === 'album' ? await albumTitle(album) : '';
    const skip = prefs.skipScreenshots && title === SCREENSHOTS_ALBUM;
    for (const { asset, video } of await mediaIn(album, kinds)) {
      if (skip) excluded.add(asset.id);
      if (seen.has(asset.id)) continue;
      seen.add(asset.id);
      out.push({ asset, video, album: title });
    }
  }
  return out.filter((f) => !excluded.has(f.asset.id));
}

type Client = Awaited<ReturnType<typeof clientForHost>>;
const localHash = async (uri: string) => (await sha256File(uri.startsWith('file://') ? fromFileUri(uri) : uri)).toLowerCase();

/** True when the computer holds the same bytes at [remotePath]. Any doubt (no right to ask, no answer) is false. */
async function alreadyThere(client: Client, remotePath: string, localUri: string): Promise<boolean> {
  try {
    const remote = (await client.batchChecksums([remotePath]))[remotePath];
    return remote !== undefined && remote.toLowerCase() === (await localHash(localUri));
  } catch {
    return false;
  }
}

/** What the chosen albums hold and how much of it is not backed up yet; zeros without photo access. */
export async function countPending(): Promise<{ total: number; pending: number }> {
  const prefs = await photoBackupStore.load();
  if (!(await hasPhotoAccess(prefs.includeVideos))) return { total: 0, pending: 0 };
  const albums = await MediaLibrary.Album.getAll();
  const wanted = new Set(albumsToScan(albums.map((a) => a.id), new Set(prefs.albumIds)));
  const found = await scanAssets(albums.filter((a) => wanted.has(a.id)), prefs);
  const done = await photoBackupStore.doneIds();
  let pending = 0;
  for (const f of found) {
    if (done.has(assetKey(f.asset.id))) continue;
    // A video too large to copy is never waiting.
    if (f.video && (await sizeOf(f.asset)) > MAX_VIDEO_BYTES) continue;
    pending++;
  }
  return { total: found.length, pending };
}

function stagedSize(destPath: string): number {
  try {
    const file = new File(toFileUri(destPath));
    return file.exists ? (file.size ?? 0) : 0;
  } catch {
    return 0;
  }
}

/** The asset's size in bytes; 0 when it cannot be read, so it stays counted. */
async function sizeOf(asset: MediaLibrary.Asset): Promise<number> {
  try {
    return new File(await asset.getUri()).size ?? 0;
  } catch {
    return 0;
  }
}

const WIFI_RECHECK_MS = 60_000;

/** Runs the backup when a timed pause ends while the app is still alive. */
let pauseTimer: ReturnType<typeof setTimeout> | undefined;
function armPauseEnd(pause: PhotoBackupPrefs['pause']): void {
  clearTimeout(pauseTimer);
  // Nothing reports the network changing, so an "until Wi-Fi" pause is looked at again every minute.
  if (pause === 'wifi') pauseTimer = setTimeout(() => void endOrTimePause().catch(ignoreError('photo backup: waiting for Wi-Fi')), WIFI_RECHECK_MS);
  if (typeof pause !== 'object' || pause === null) return;
  pauseTimer = setTimeout(() => void runPhotoBackup({ interactive: false }).catch(ignoreError('photo backup: end of pause')), Math.max(0, pause.until - Date.now()));
}

/** At app start: a pause that ran out while the app was closed ends now, one still running is timed. */
async function endOrTimePause(): Promise<void> {
  const prefs = await photoBackupStore.load();
  if (!prefs.enabled || !prefs.pause) return;
  if (isPauseActive(prefs.pause, Date.now(), prefs.pause === 'wifi' && (await onWifi()))) armPauseEnd(prefs.pause);
  else await runPhotoBackup({ interactive: false });
}

/** Pauses the backup uploads under way and records the owner's choice, so runs wait until it ends. */
export async function pauseBackup(choice: PauseChoice): Promise<void> {
  const pause = pauseFor(choice, new Date());
  await photoBackupStore.save({ ...(await photoBackupStore.load()), pause });
  armPauseEnd(pause);
  bypass.clear();
  pauses++;
  const active = (await transfers.list()).filter((r) => isBackupUpload(r) && (r.state === 'RUNNING' || r.state === 'QUEUED'));
  await photoBackupStore.holdUploads(active.map((r) => r.id));
  for (const r of active) await transfers.pause(r.id);
}

export async function resumeBackup(): Promise<BackupResult> {
  clearTimeout(pauseTimer);
  await photoBackupStore.save({ ...(await photoBackupStore.load()), pause: null });
  return runPhotoBackup();
}

/** Sends one failed photo again. One whose private copy is gone is dropped and picked up by a fresh run. */
export async function retryBackupUpload(r: TransferRecord): Promise<void> {
  if (new File(toFileUri(r.destPath)).exists) return void (await transfers.resume(r.id));
  await transfers.remove(r.id);
  await runPhotoBackup();
}

export type Freeable = { assets: MediaLibrary.Asset[]; bytes: number };
const CHECKSUM_BATCH = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Backed-up photos older than the keep period, with their size: candidates only, nothing is verified here. */
export async function findFreeable(): Promise<Freeable> {
  const prefs = await photoBackupStore.load();
  const out: Freeable = { assets: [], bytes: 0 };
  if (!prefs.keepDays || !(await hasPhotoAccess(prefs.includeVideos))) return out;
  const paths = await photoBackupStore.donePaths();
  const done = await photoBackupStore.doneIds();
  const before = Date.now() - prefs.keepDays * DAY_MS;
  for (const { asset } of await scanAssets(await MediaLibrary.Album.getAll(), prefs)) {
    const key = assetKey(asset.id);
    if (!done.has(key) || paths[key] === undefined) continue;
    const created = await asset.getCreationTime();
    if (created === null || created > before) continue;
    out.assets.push(asset);
    out.bytes += new File(await asset.getUri()).size;
  }
  return out;
}

/**
 * Removes from the phone those of [assets] the computer is proven to hold: each one's checksum is read from the computer
 * and compared with the phone's copy just before. Android then asks the owner to confirm. Returns how many were removed.
 */
export async function freeUpSpace(assets: MediaLibrary.Asset[]): Promise<number> {
  const prefs = await photoBackupStore.load();
  const scope = await photoBackupStore.activeScope();
  const host = (await hostStore.listHosts()).find((h) => h.id === prefs.hostId);
  if (!host || scope?.hostId !== host.id) return 0;
  const client = await clientForHost(host);
  const paths = await photoBackupStore.donePaths();
  const verified: MediaLibrary.Asset[] = [];
  for (let i = 0; i < assets.length; i += CHECKSUM_BATCH) {
    const batch = assets.slice(i, i + CHECKSUM_BATCH).filter((a) => paths[assetKey(a.id)] !== undefined);
    const remote = await client.batchChecksums(batch.map((a) => paths[assetKey(a.id)]));
    for (const asset of batch) {
      const hash = remote[paths[assetKey(asset.id)]];
      if (hash !== undefined && hash.toLowerCase() === (await localHash(await asset.getUri()))) verified.push(asset);
    }
  }
  if (verified.length > 0) await MediaLibrary.Asset.delete(verified);
  return verified.length;
}

/** The uploads the last run counted, so the page follows those and not ones left over from an earlier run. */
const counted = { queued: new Set<string>(), waiting: new Set<string>() };
export const countedUploadIds = (kind: 'queued' | 'waiting'): string[] => [...counted[kind]];

/**
 * One-way photo backup: uploads photos that are not yet recorded as backed up to the folder the computer's owner chose.
 * Each photo is copied into app storage and queued as a durable native upload named `pb-<asset id>`; the asset is
 * recorded as done only when that upload finishes (see [watchPhotoBackup]), so a failed upload is retried next run.
 */
async function runPhotoBackupOnce(o: { interactive: boolean }): Promise<BackupResult> {
  const pausesAtStart = pauses;
  counted.queued.clear();
  counted.waiting.clear();
  const prefs = await photoBackupStore.load();
  if (!prefs.enabled) return { kind: 'disabled' };
  if (!prefs.hostId) return { kind: 'notConfigured' };
  const unmet = await unmetConstraint(prefs);
  if (unmet) return { kind: 'skipped', reason: unmet };
  // A pause that has run out is cleared so the screen stops showing it.
  if (prefs.pause) await photoBackupStore.save({ ...prefs, pause: null });
  const resumed = await resumeHeldBackups();
  if (!(o.interactive ? await requestPhotoAccess(prefs.includeVideos) : await hasPhotoAccess(prefs.includeVideos))) return { kind: 'permissionDenied' };

  const host = (await hostStore.listHosts()).find((h) => h.id === prefs.hostId);
  if (!host) return { kind: 'notConfigured' };

  // The destination is the computer's call, read fresh each run so a change there applies to the next backup.
  const client = await clientForHost(host);
  let root: string;
  try {
    const s = await client.status();
    root = s.photoBackupRoot;
    // A status without the field at all (an older or odd computer) counts as no folder, like an empty one.
    const hasRoot = typeof root === 'string' && root !== '';
    if (!(s.photoBackupConfigured || hasRoot)) return { kind: 'serverNotConfigured' };
    if (!(s.photoBackupAvailable ?? hasRoot) || !hasRoot) return { kind: 'skipped', reason: 'policy', host: host.label };
  } catch (e) {
    // A 401 means the computer answered and no longer accepts this phone: that is not "could not reach".
    const refused = e instanceof AgentApiError && e.statusCode === HTTP_UNAUTHORIZED;
    return { kind: 'skipped', reason: refused ? 'refused' : 'unreachable', host: host.label };
  }

  // What was backed up belongs to one computer and folder: a different one starts from nothing.
  const scope: DoneScope = { hostId: host.id, root };
  await photoBackupStore.enterScope(scope);
  // Recorded only once the computer has answered, so an attempt that never reached it is retried at the next wake.
  await photoBackupStore.setLastRun(Date.now());

  const albums = await MediaLibrary.Album.getAll();
  const wanted = new Set(albumsToScan(albums.map((a) => a.id), new Set(prefs.albumIds)));
  // Albums were chosen but none exists any more: that is not "nothing to do".
  if (prefs.albumIds.length > 0 && wanted.size === 0) return { kind: 'albumsGone' };
  const found = await scanAssets(albums.filter((a) => wanted.has(a.id)), prefs);

  const done = await photoBackupStore.doneIds();
  const pending = found.filter((f) => !done.has(assetKey(f.asset.id)));
  if (pending.length === 0) return { kind: 'upToDate' };

  const nickname = prefs.deviceName?.trim();
  const segment = nickname ? sanitizeSegment(nickname) : ((await deviceIdNative())?.slice(0, 8) ?? 'phone');
  const address = client.activeAddress ?? host.address;
  const records = await transfers.list();
  const existing = new Map(records.map((r) => [r.id, r]));
  // Each queued photo keeps a private copy until it uploads: copy only as many as the cap allows, the next run takes the rest.
  // Only uploads to this computer and folder take a place: a record for another target is replaced, not added to.
  const inScope = records.filter((r) => isInScope(r, scope));
  let copyBudget = stagingBudget(inScope);
  let stagedBytes = inScope.filter((r) => isBackupUpload(r) && r.state !== 'DONE' && r.state !== 'CANCELLED').reduce((n, r) => n + stagedSize(r.destPath), 0);
  let count = 0;
  let waiting = 0;
  let refused = 0;
  let refusal: string | null = null;
  let failed = 0;
  let notReady = 0;
  let deferred = false;
  for (const { asset, video, album } of pending) {
    if (pauses !== pausesAtStart) break;
    let stagedDir: Directory | null = null;
    try {
      const id = backupTransferId(asset.id);
      const prior = existing.get(id);
      // A failed or paused upload (the app was closed mid-way) keeps its session on the computer and its staged copy
      // here, so it picks up where it stopped. Starting a new session instead would leave the old one open, and the
      // computer allows only four per device.
      const action = classifyPrior(prior, { hostId: host.id, address, root }, () => new File(toFileUri(prior?.destPath ?? '')).exists);
      if (action === 'done') {
        await photoBackupStore.markDone(scope, [assetKey(asset.id)], prior ? { [assetKey(asset.id)]: prior.remotePath } : {});
        continue;
      }
      if (action === 'waiting') {
        counted.waiting.add(id);
        waiting++;
        continue;
      }
      // Still uploading to another computer or folder: it cannot be replaced yet, so this photo waits for the next run.
      if (action === 'busy') {
        notReady++;
        continue;
      }
      if (action === 'refused') {
        refused++;
        refusal ??= prior?.error ?? null;
        continue;
      }
      if (action === 'resume') {
        // A paused upload the app did not pause is the owner's own pause: it waits for the owner.
        if (prior?.state === 'PAUSED' && !resumed.has(id)) {
          counted.waiting.add(id);
          waiting++;
          continue;
        }
        if (!resumed.has(id)) await transfers.resume(id);
        counted.queued.add(id);
        count++;
        continue;
      }
      if (copyBudget <= 0) {
        deferred = true;
        break;
      }
      if (prior) await transfers.remove(id);
      const src = new File(await asset.getUri());
      // A file still being written is not copied yet; it counts as not ready so the run does not claim it is up to date.
      if (!(await isFileStable(() => src.size))) {
        notReady++;
        continue;
      }
      const filename = await asset.getFilename();
      const name = `${assetKey(asset.id)}${safeExtension(filename)}`;
      const created = new Date((await asset.getCreationTime()) ?? Date.now());
      if (video && src.size > MAX_VIDEO_BYTES) continue;
      const remotePath = backupRemotePath(root, created, name, segment, prefs.layout, album);
      if (prefs.skipExisting && (await alreadyThere(client, remotePath, src.uri))) {
        await photoBackupStore.markDone(scope, [assetKey(asset.id)], { [assetKey(asset.id)]: remotePath }, false);
        continue;
      }
      const size = src.size ?? 0;
      if (stagedBytes > 0 && stagedBytes + size > MAX_STAGED_BYTES) {
        deferred = true;
        break;
      }
      const dir = createUploadStagingDir(id);
      dir.create({ idempotent: true, intermediates: true });
      stagedDir = dir;
      const staged = new File(dir, name);
      await src.copy(staged);
      await enqueueUploadTransfer({ id, hostId: host.id, address, localPath: fromFileUri(staged.uri), remotePath, overwrite: false });
      counted.queued.add(id);
      stagedBytes += size;
      copyBudget--;
      count++;
      // Paused while this one was being copied: it waits with the rest.
      if (pauses !== pausesAtStart) {
        await photoBackupStore.holdUploads([id]);
        await transfers.pause(id);
        break;
      }
    } catch {
      // An asset that cannot be read or copied (removed meanwhile, limited access, storage full) is skipped and retried next run.
      // Its half-made staged copy goes too, or the next run's copy would collide with it and the space would leak.
      try {
        stagedDir?.delete();
      } catch {
        // Already gone.
      }
      failed++;
    }
  }
  if (pauses !== pausesAtStart) return { kind: 'skipped', reason: 'paused' };
  if (count > 0) return { kind: 'enqueued', count };
  // Photos are waiting behind a full staging area: that is not "up to date".
  if (deferred) return { kind: 'incomplete', count: pending.length };
  if (failed + notReady > 0) return { kind: 'incomplete', count: failed + notReady };
  // Up to date only when every photo has arrived: refused or still-uploading ones are reported as what they are.
  if (refused > 0) return { kind: 'refused', count: refused, reason: transferErrorMessage(refusal, 'UPLOAD') };
  if (waiting > 0) return { kind: 'waiting', count: waiting };
  return { kind: 'upToDate' };
}

/**
 * Records finished photo uploads in the backed-up set; runs for the life of the app. Only uploads to the computer and
 * folder the set describes count; the next run sorts out the rest. Returns the unsubscribe.
 */
export function watchPhotoBackup(): () => void {
  // One watcher however many ask (the root layout and the background job share a runtime), or each would notify.
  if (watchers++ === 0) {
    stopWatcher = startWatcher();
    void endOrTimePause().catch(ignoreError('photo backup: pause at start'));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--watchers === 0) stopWatcher();
  };
}

let watchers = 0;
let stopWatcher: () => void = () => {};

function startWatcher(): () => void {
  const note = async (records: TransferRecord[]) => {
    const scope = await photoBackupStore.activeScope();
    if (scope === null) return;
    const arrivedHere = records.filter((r) => isBackedUp(r) && isBackupUpload(r) && isInScope(r, scope));
    const paths: Record<string, string> = {};
    for (const r of arrivedHere) {
      const key = assetIdFromTransferId(r.id);
      if (key !== null) paths[key] = r.remotePath;
    }
    await photoBackupStore.markDone(scope, Object.keys(paths), paths);
  };
  // Where each backup upload stands with the app's own pause. 'armed': the app has just paused it and the engine has not
  // confirmed yet, so events still arriving are leftovers. 'paused': a PAUSED state was seen, so a later sign of life
  // from it means the owner resumed it by hand.
  const phase = new Map<string, 'armed' | 'paused'>();
  // A counter that only grows, and the tick at which each upload was last touched by a live event or by the app's own
  // pause. A startup snapshot is older than anything touched after it began, so it loses to those.
  let tick = 0;
  const touchedAt = new Map<string, number>();
  const touch = (id: string) => touchedAt.set(id, ++tick);
  const snapshotTick = tick;
  void transfers
    .list()
    .then((records) => {
      for (const r of records) {
        if (r.state === 'PAUSED' && isBackupUpload(r) && (touchedAt.get(r.id) ?? 0) <= snapshotTick) phase.set(r.id, 'paused');
      }
      return note(records);
    })
    .catch(ignoreError('photo backup: transfer list'));
  /**
   * Keeps the held set to pauses the app made and nobody has undone: an upload the owner resumed by hand is no longer
   * the app's to resume, so a pause the owner makes afterwards stays paused. Only a state seen after a PAUSED one counts,
   * so the events that still arrive while the app's own pause is taking effect are ignored, and every new pause by the
   * app starts that wait over (see [enforce]).
   */
  const trackOwnerResume = (r: TransferRecord) => {
    if (!isBackupUpload(r)) return;
    touch(r.id);
    if (r.state === 'PAUSED') {
      phase.set(r.id, 'paused');
    } else if (r.state === 'RUNNING' || r.state === 'QUEUED') {
      if (phase.get(r.id) !== 'paused') return;
      phase.delete(r.id);
      void photoBackupStore.releaseUploads([r.id]).catch(ignoreError('photo backup: release held upload'));
    } else {
      phase.delete(r.id);
    }
  };
  let lastCheck = 0;
  // Uploads already queued keep going after the run that queued them: pause them when Wi-Fi or charging stops holding.
  const enforce = async (r: TransferRecord) => {
    if (r.state !== 'RUNNING' || !isBackupUpload(r)) return;
    const now = Date.now();
    if (now - lastCheck < CONSTRAINT_RECHECK_MS) return;
    lastCheck = now;
    if (!(await unmetConstraint(await photoBackupStore.load()))) return;
    const running = (await transfers.list()).filter((x) => x.state === 'RUNNING' && isBackupUpload(x));
    // A new pause by the app: whatever was seen of these uploads before (a pause the owner has since undone, a startup
    // snapshot) no longer counts, so the owner's resume is only recognised after the engine confirms this pause.
    for (const x of running) {
      phase.set(x.id, 'armed');
      touch(x.id);
    }
    // Written down first, so a later run knows these pauses are the app's to undo.
    await photoBackupStore.holdUploads(running.map((x) => x.id));
    for (const x of running) await transfers.pause(x.id);
  };
  // The uploads that arrived or failed since the queue was last empty: what one notification reports.
  const arrived = new Set<string>();
  const failed = new Set<string>();
  const report = async (r: TransferRecord) => {
    if (!isBackupUpload(r)) return;
    if (r.state === 'DONE') arrived.add(r.id);
    else if (r.state === 'FAILED' && !isBackedUp(r)) failed.add(r.id);
    else return;
    if ((await transfers.list()).some((x) => isBackupUpload(x) && (x.state === 'RUNNING' || x.state === 'QUEUED'))) return;
    // A run still queuing may briefly leave nothing active.
    if (runsInFlight === 0) bypass.clear();
    const sent = arrived.size;
    const lost = failed.size;
    arrived.clear();
    failed.clear();
    const prefs = await photoBackupStore.load();
    if (lost > 0 && prefs.notifyFail) await notifyUser(t('photoBackupTitle'), t('pbNotifyFailed', { count: lost }), 'run');
    else if (sent > 0 && prefs.notifyDone) await notifyUser(t('photoBackupTitle'), t('pbNotifyDone', { count: sent }), 'run');
  };
  // Back on screen: a pause may have run out, or Wi-Fi returned, while the app was away.
  const shown = AppState.addEventListener('change', (state) => {
    if (state === 'active') void endOrTimePause().catch(ignoreError('photo backup: pause on return'));
  });
  const off = transfers.subscribe((r) => {
    trackOwnerResume(r);
    void report(r).catch(ignoreError('photo backup: notification'));
    void note([r]).catch(ignoreError('photo backup: mark done'));
    void enforce(r).catch(ignoreError('photo backup: constraint recheck'));
  });
  return () => {
    shown.remove();
    off();
  };
}

/**
 * Forgets what was backed up so everything is uploaded again. The finished upload records go too: they stay in the transfer
 * list, and [watchPhotoBackup] and the enqueue loop would otherwise mark those photos done again without uploading them.
 * Refused uploads go as well: runs leave them alone, so this is how the owner has them sent again after fixing the cause.
 */
export async function resetPhotoBackupRecord(): Promise<void> {
  const records = await transfers.list();
  for (const r of records) {
    if (!isBackupUpload(r)) continue;
    if (isBackedUp(r) || isRefused(r)) await transfers.remove(r.id);
  }
  await photoBackupStore.clearDone();
}
