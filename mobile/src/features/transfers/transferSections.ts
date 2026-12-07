import { calendarDaysBetween, formatSize } from '../../core/format';
import type { TransferRecord } from '../../core/native';
import { t } from '../../i18n';
import { assetIdFromTransferId } from '../photoBackup/photoBackupLogic';
import { groupTransfers, isActive, isNameClash, isUpload, transferProgress } from './transferLogic';

/** The Transfers screen's four groups, each newest first. */
export type TransferSections = {
  /** Uploads stopped by a name clash: they need the owner to choose. */
  waiting: TransferRecord[];
  /** Running, queued or paused. */
  moving: TransferRecord[];
  /** Failed for any other reason. */
  failed: TransferRecord[];
  /** Finished or cancelled. */
  done: TransferRecord[];
};

/** Splits every transfer into the screen's groups; a name clash leaves the failed list and goes to "waiting". */
export function sectionTransfers(all: readonly TransferRecord[]): TransferSections {
  const g = groupTransfers([...all]);
  return {
    waiting: g.failed.filter(isNameClash),
    moving: g.active,
    failed: g.failed.filter((r) => !isNameClash(r)),
    done: g.finished,
  };
}

/** Takes the transfers that are waiting for their computer, as `waits` decides, out of the failed ones; order is kept. */
export function splitAwaitingComputer(failed: readonly TransferRecord[], waits: (r: TransferRecord) => boolean): { awaiting: TransferRecord[]; failed: TransferRecord[] } {
  return { awaiting: failed.filter(waits), failed: failed.filter((r) => !waits(r)) };
}

/**
 * Splits the finished transfers: the photo-backup uploads that finished (one per photo, grouped into a single summary row)
 * and everything else. Failed and running backups are not finished, so they stay individual rows in their own groups.
 */
export function splitBackupDone(done: readonly TransferRecord[]): { backups: TransferRecord[]; others: TransferRecord[] } {
  const isFinishedBackup = (r: TransferRecord) => r.state === 'DONE' && isUpload(r) && assetIdFromTransferId(r.id) !== null;
  return { backups: done.filter(isFinishedBackup), others: done.filter((r) => !isFinishedBackup(r)) };
}

/** Whole percent done, or null while the size is not known. */
export function percentDone(r: TransferRecord): number | null {
  const p = transferProgress(r);
  return p === null ? null : Math.floor(p * 100);
}

/** "to Studio PC · 63%" (or "from ..."); the computer part is left out when its name is not known, the percent while the size is unknown. */
export function movingLine(r: TransferRecord, computer: string | undefined): string {
  const where = computer ? t(isUpload(r) ? 'trTo' : 'trFrom', { computer }) : t(isUpload(r) ? 'trSending' : 'trReceiving');
  const pct = percentDone(r);
  return pct === null ? where : `${where} · ${pct}%`;
}

/** Bytes done and in all, over the moving transfers whose size is known. */
export function movingTotals(moving: readonly TransferRecord[]): { done: number; total: number } {
  return moving.reduce((sum, r) => (r.total > 0 ? { done: sum.done + Math.min(r.received, r.total), total: sum.total + r.total } : sum), { done: 0, total: 0 });
}

/** The pause-all button: how many transfers it would pause, and whether it resumes instead (nothing runs, something is paused). */
export function pauseAllTarget(moving: readonly TransferRecord[]): { ids: string[]; resume: boolean } {
  const running = moving.filter(isActive);
  if (running.length > 0) return { ids: running.map((r) => r.id), resume: false };
  return { ids: moving.filter((r) => r.state === 'PAUSED').map((r) => r.id), resume: true };
}

/** What is known about one side of a name clash. Missing numbers are shown as an unknown, never as zero. */
export type ClashSide = { size?: number; modifiedAt?: number };
export type ClashColumn = { heading: string; size: string; when: string };

const pad = (n: number) => String(n).padStart(2, '0');

/** "Today 14:20", "Yesterday 09:14" or a short date, in local time; empty when the moment is unknown. */
export function clashWhen(at: number | undefined, now: Date = new Date()): string {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return '';
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = calendarDaysBetween(d, now);
  if (days === 0) return t('trToday', { time });
  if (days === 1) return t('trYesterday', { time });
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

/**
 * The two columns of the clash compare: the file being sent, and the one already on the computer. Null means still loading or
 * vanished; 'unreadable' means the read failed. Both show their size as unknown.
 */
export function clashColumns(sending: ClashSide | 'unreadable', existing: ClashSide | 'unreadable' | null, computer: string, now: Date = new Date()): [ClashColumn, ClashColumn] {
  const col = (heading: string, s: ClashSide | 'unreadable' | null): ClashColumn => {
    const known = s && s !== 'unreadable' ? s : null;
    return {
      heading,
      size: known?.size === undefined ? t('trUnknown') : formatSize(known.size),
      when: clashWhen(known?.modifiedAt, now),
    };
  };
  return [col(t('trClashSending'), sending), col(t('trClashThere', { computer }), existing)];
}
