import type { StringKey } from '../../i18n';
import type { Params } from '../../i18n/format';
import type { BackupResult } from './photoBackupService';

/** One piece of text as a string-table key plus its values, so a caller can translate it and a test can check which text was chosen. */
export type Msg = { key: StringKey; params?: Params };

export type StatusState =
  | 'notSetUp' | 'off' | 'chooseComputer' | 'idleEmpty' | 'upToDate' | 'running' | 'stillUploading'
  | 'pausedWifi' | 'pausedCharging' | 'pausedBattery' | 'pausedByOwner' | 'unreachable' | 'notAccepted' | 'couldNotPrepare' | 'noDestination'
  | 'permissionDenied' | 'phoneRemoved' | 'albumsGone' | 'policyBlocked' | 'waitingForComputer';

/** The one action a status offers besides the page's own Back up now button. */
export type StatusAction = 'tryAgain' | 'resetRecord' | 'openSettings' | null;

export type BackupStatus = {
  state: StatusState;
  /** Attention states are drawn with a warning icon as well as words; colour alone never carries state. */
  tone: 'neutral' | 'ok' | 'attention';
  /** The short line under "Photo backup" on the This phone screen. */
  row: Msg;
  /** The first line of the status row on the Photo backup page (also what a toast echoes). */
  headline: Msg;
  /** The second line of the status row, or null when the headline says it all. */
  detail: Msg | null;
  action: StatusAction;
};

export type StatusInput = {
  /** A computer to back up to has been chosen. */
  hostChosen: boolean;
  enabled: boolean;
  /** Label of the chosen computer. */
  computer: string;
  /** Photos backed up to the chosen computer so far. */
  backedUp: number;
  /** Photos queued or uploading that have not finished yet. */
  pending: number;
  /** What the latest backup run or permission request ended with; null when none happened on this screen. */
  last: BackupResult | null;
  /** Whether the chosen computer is answering; only an explicit false makes an empty backup wait for it. */
  reached?: boolean;
};

const make = (state: StatusState, tone: BackupStatus['tone'], row: Msg, headline: Msg, detail: Msg | null = null, action: StatusAction = null): BackupStatus => ({ state, tone, row, headline, detail, action });

/** The status shown when backup is switched off. */
const offStatus = (): BackupStatus => make('off', 'neutral', { key: 'phBackupOff' }, { key: 'enableBackupFirst' });

/** The status shown when no computer is chosen; [headline] says what to do next. */
const chooseComputerStatus = (headline: Msg): BackupStatus => make('chooseComputer', 'attention', { key: 'phBackupAttentionChooseComputer' }, headline);

/** The status for a run that ended in a problem or a wait, or null when [last] is not one (the caller then reads the counts). */
function fromResult(last: BackupResult, i: StatusInput): BackupStatus | null {
  switch (last.kind) {
    case 'incomplete':
      return make('couldNotPrepare', 'attention', { key: 'phBackupAttentionIncomplete', params: { count: last.count } }, { key: 'backupIncomplete', params: { count: last.count } }, null, 'tryAgain');
    case 'refused':
      return make('notAccepted', 'attention', { key: 'phBackupAttentionRefused', params: { count: last.count } }, { key: 'backupRefused', params: { count: last.count, reason: last.reason } }, null, 'resetRecord');
    case 'disabled':
      return offStatus();
    case 'notConfigured':
      return chooseComputerStatus({ key: 'pickPcFirst' });
    case 'albumsGone':
      return make('albumsGone', 'attention', { key: 'phBackupAttentionAlbumsGone' }, { key: 'backupAlbumsGone' });
    case 'serverNotConfigured':
      return make('noDestination', 'attention', { key: 'phBackupAttentionNoDestination' }, { key: 'serverDestNotConfigured' });
    case 'skipped': {
      const host = last.host ?? i.computer;
      if (last.reason === 'wifi') return make('pausedWifi', 'neutral', { key: 'phBackupPausedWifi' }, { key: 'backupWaitingWifi' }, { key: 'backupStatusWifiDetail' });
      if (last.reason === 'charging') return make('pausedCharging', 'neutral', { key: 'phBackupPausedCharging' }, { key: 'backupWaitingCharging' }, { key: 'backupStatusChargingDetail' });
      if (last.reason === 'battery') return make('pausedBattery', 'neutral', { key: 'pbWaitingBattery' }, { key: 'pbWaitingBattery' }, { key: 'pbWaitingBatteryDetail' });
      if (last.reason === 'paused') return make('pausedByOwner', 'neutral', { key: 'pbPaused' }, { key: 'pbPaused' }, { key: 'pbPauseSubtitle' });
      if (last.reason === 'refused') return make('phoneRemoved', 'attention', { key: 'phBackupAttentionRepair' }, { key: 'phoneRemovedMessage' });
      if (last.reason === 'unreachable') return make('unreachable', 'attention', { key: 'phBackupAttentionUnreachable', params: { computer: host } }, { key: 'backupStatusUnreachable', params: { computer: host } }, { key: 'backupStatusUnreachableDetail' }, 'tryAgain');
      return make('policyBlocked', 'attention', { key: 'phBackupAttentionPolicy' }, { key: 'backupPolicyBlocked', params: { host } });
    }
    default:
      return null;
  }
}

/** The saved settings and the backed-up count alone, for when no run is in progress. */
type SavedInput = Pick<StatusInput, 'hostChosen' | 'enabled' | 'computer' | 'backedUp'>;

function restingStatus(i: SavedInput): BackupStatus {
  if (!i.enabled) {
    return i.hostChosen
      ? offStatus()
      : make('notSetUp', 'neutral', { key: 'phPhotoBackupHint' }, { key: 'photoBackupSetupTitle' });
  }
  if (!i.hostChosen) return chooseComputerStatus({ key: 'chooseComputerToBackUpTo' });
  if (i.backedUp === 0) return make('idleEmpty', 'neutral', { key: 'phBackupOnEmpty' }, { key: 'backupStatusOn' }, { key: 'backupStatusOnDetail', params: { computer: i.computer } });
  return make('upToDate', 'ok', { key: 'phBackupOnCount', params: { count: i.backedUp } }, { key: 'alreadyUpToDate' }, { key: 'backupStatusUpToDateDetail', params: { count: i.backedUp, computer: i.computer } });
}

/** The This phone row from the saved settings alone: no run is in progress, so none of its states apply. */
export function savedStatusRow(i: SavedInput): Msg {
  return restingStatus(i).row;
}

/**
 * Turns the saved settings, the photo counts and the last run's result into the single state the person should see.
 * Permission denied outranks everything (it can be the reason the toggle is off); then set-up and on/off; then a run's
 * problem or wait; then uploads still in flight; then, with nothing backed up yet, a wait for a computer that has not
 * answered; and last the resting state read from the backed-up count.
 */
export function backupStatus(i: StatusInput): BackupStatus {
  const { last, pending } = i;
  if (last?.kind === 'permissionDenied') {
    return make('permissionDenied', 'attention', { key: 'phBackupNeedsPhotoAccess' }, { key: 'backupStatusPhotoAccessOff' }, { key: 'backupStatusPhotoAccessDetail' }, 'openSettings');
  }
  if (!i.enabled || !i.hostChosen) return restingStatus(i);
  const problem = last ? fromResult(last, i) : null;
  if (problem) return problem;
  if (pending > 0) {
    const count = { count: pending };
    if (last?.kind === 'waiting') return make('stillUploading', 'neutral', { key: 'backupStillUploading', params: count }, { key: 'backupStillUploading', params: count });
    return make('running', 'neutral', { key: 'backingUpPhotos', params: count }, { key: 'backingUpPhotos', params: count });
  }
  const resting = restingStatus(i);
  if (resting.state === 'idleEmpty' && i.reached === false) {
    return make('waitingForComputer', 'neutral', { key: 'phBackupWaitingComputer' }, { key: 'backupWaitingComputer' }, { key: 'backupWaitingComputerDetail', params: { computer: i.computer } });
  }
  return resting;
}
