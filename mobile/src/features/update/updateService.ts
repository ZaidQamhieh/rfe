import { Directory, File, Paths } from 'expo-file-system';

import { canInstallPackages, installApk, openInstallSettings, publicDownload, publicDownloadCancel, sha256File, appBuild } from '../../core/native';
import { keyValue } from '../../services';
import { isUpdateAvailable, LATEST_MANIFEST_URL, LATEST_SIGNATURE_URL, manifestSignatureOk, parseRelease, percent, type AppRelease } from './updateLogic';
import { t } from '../../i18n';

const DISMISSED_KEY = 'rfe_update_dismissed_code_v1';
/** How often the download progress callback reports, in ms. */
const PROGRESS_INTERVAL_MS = 300;

/** Fetches the newest published release; null when it is not newer than this build. Throws when the check itself fails. */
export async function checkForUpdate(): Promise<AppRelease | null> {
  try {
    return await checkOnce();
  } catch (e) {
    // A release published between the two fetches pairs one manifest with another's signature: look once more.
    if (e instanceof Error && e.message === SIGNATURE_ERROR) return checkOnce();
    throw e;
  }
}

const SIGNATURE_ERROR = t('updateUnsigned');

async function checkOnce(): Promise<AppRelease | null> {
  const res = await fetch(LATEST_MANIFEST_URL, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  const text = body.trim();
  if (text === '') return null;
  // The manifest is trusted only with the project's signature over its exact bytes (audit F-106).
  const sigRes = await fetch(LATEST_SIGNATURE_URL);
  if (!sigRes.ok || !manifestSignatureOk(body, await sigRes.text())) throw new Error(SIGNATURE_ERROR);
  const release = parseRelease(JSON.parse(text));
  return isUpdateAvailable(await appBuild(), release) ? release : null;
}

export async function dismissedCode(): Promise<number> {
  const raw = await keyValue.get(DISMISSED_KEY);
  const n = raw === null ? 0 : Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** Records a dismissal; it never lowers the stored value. */
export async function dismissUpdate(code: number): Promise<void> {
  if (code > (await dismissedCode())) await keyValue.set(DISMISSED_KEY, String(code));
}

const apkFile = (code: number) => {
  const dir = new Directory(Paths.cache, 'updates');
  dir.create({ idempotent: true, intermediates: true });
  return new File(dir, `update-${code}.apk`);
};
const nativePath = (f: File) => decodeURIComponent(f.uri.replace('file://', ''));

async function verified(release: AppRelease, file: File): Promise<boolean> {
  if (!file.exists || file.size !== release.size) return false;
  return (await sha256File(nativePath(file))).toLowerCase() === release.sha256;
}

/** True when a complete, verified copy of this release is already on disk. */
export async function isApkReady(release: AppRelease): Promise<boolean> {
  return verified(release, apkFile(release.versionCode));
}

const downloadId = (release: AppRelease) => `update${release.versionCode}`;

/** Stops a running download; the part already fetched is kept and resumed next time. */
export const cancelUpdate = (release: AppRelease): Promise<void> => publicDownloadCancel(downloadId(release));

/** A running download and everyone listening to its progress (the caller that started it and any that joined). */
const active = new Map<number, { job: Promise<void>; listeners: Set<(pct: number) => void> }>();

/**
 * Downloads (or resumes) the release's APK and verifies it. A second call for the same build joins the running one, so
 * the background pre-download and a tap on Update never write the same file twice; the joining call's [onProgress]
 * is reported to as well. A failed check deletes the file.
 */
export function downloadUpdate(release: AppRelease, onProgress?: (pct: number) => void): Promise<void> {
  const running = active.get(release.versionCode);
  if (running) {
    if (onProgress) running.listeners.add(onProgress);
    return running.job;
  }
  const listeners = new Set<(pct: number) => void>();
  if (onProgress) listeners.add(onProgress);
  const report = (pct: number) => listeners.forEach((l) => l(pct));
  const job = (async () => {
    const file = apkFile(release.versionCode);
    if (await verified(release, file)) return;
    const id = downloadId(release);
    let offset = file.exists ? file.size : 0;
    if (offset > release.size) {
      file.delete();
      offset = 0;
    }
    const timer = setInterval(() => file.exists && report(percent(file.size, release.size)), PROGRESS_INTERVAL_MS);
    try {
      await publicDownload(id, release.url, nativePath(file), offset);
    } finally {
      clearInterval(timer);
    }
    if (!(await verified(release, file))) {
      file.delete();
      throw new Error(t('updateBadFile'));
    }
    report(100);
  })().finally(() => active.delete(release.versionCode));
  active.set(release.versionCode, { job, listeners });
  return job;
}

/** The download of this build already under way, reporting to [onProgress]; null when there is none. */
export function runningDownload(release: AppRelease, onProgress: (pct: number) => void): Promise<void> | null {
  const running = active.get(release.versionCode);
  running?.listeners.add(onProgress);
  return running?.job ?? null;
}

export type InstallOutcome = 'started' | 'needsPermission' | 'failed';

/** Hands the verified APK to the system installer. Without the "install unknown apps" switch, opens its settings page instead. */
export async function installUpdate(release: AppRelease): Promise<InstallOutcome> {
  if (!(await canInstallPackages())) {
    await openInstallSettings();
    return 'needsPermission';
  }
  return (await installApk(nativePath(apkFile(release.versionCode)))) ? 'started' : 'failed';
}
