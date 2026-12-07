import type { AgentStatus, BandwidthSettings, Drive } from '../../core/api/models';
import { formatRate } from '../../core/format';
import { ignoreError } from '../../core/log';
import { t } from '../../i18n';

/** Upload/download limit choices in bytes per second; 0 is unlimited. */
export const BANDWIDTH_PRESETS = [0, 1, 5, 10, 50].map((mb) => mb * 1024 * 1024);

export const bandwidthLabel = (bytesPerSec: number) => (bytesPerSec === 0 ? t('bandwidthUnlimited') : formatRate(bytesPerSec));
/** Picker options: the presets, plus the host's current value first when it is not one of them. */
export const bandwidthOptions = (current: number) => (BANDWIDTH_PRESETS.includes(current) ? BANDWIDTH_PRESETS : [current, ...BANDWIDTH_PRESETS]);

export { nextAppCapabilities, nextFileGrants, patchDevice } from '../../core/api/models';

/** The audit-trail actions the app knows; anything newer falls back to its raw name. */
const AUDIT_LABEL: Record<string, Parameters<typeof t>[0]> = {
  pair: 'auditPair',
  register: 'auditRegister',
  login: 'auditLogin',
  login_failed: 'auditLoginFailed',
  device_revoked: 'auditDeviceRevoked',
  device_removed: 'auditDeviceRemoved',
  device_updated: 'auditDeviceUpdated',
  share_created: 'auditShareCreated',
  share_revoked: 'auditShareRevoked',
  agent_restart: 'auditAgentRestart',
};
export const auditLabel = (action: string) => (AUDIT_LABEL[action] ? t(AUDIT_LABEL[action]) : action);

/** What the settings page shows about a computer, as last loaded from it; `deviceId` is this phone's entry there. */
export type SettingsSnapshot = { status: AgentStatus; drives: Drive[]; bandwidth: BandwidthSettings; deviceId: string | null; pairedAt?: number };

/** The text saved for later offline use: only the snapshot's own fields, whatever else the object carries. */
export const settingsSnapshotJson = ({ status, drives, bandwidth, deviceId, pairedAt }: SettingsSnapshot) => JSON.stringify({ status, drives, bandwidth, deviceId, pairedAt });

/** Reads saved settings back; null when nothing was saved or the text no longer has the expected shape. */
export function parseSettingsSnapshot(raw: string | null): SettingsSnapshot | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<SettingsSnapshot> | null;
    const ok =
      typeof v?.status?.agentName === 'string' &&
      Array.isArray(v.status.roots) &&
      Array.isArray(v.drives) &&
      typeof v.bandwidth?.maxUploadBytesPerSec === 'number' &&
      typeof v.bandwidth.maxDownloadBytesPerSec === 'number' &&
      (v.deviceId === null || typeof v.deviceId === 'string');
    return ok ? (v as SettingsSnapshot) : null;
  } catch (e) {
    ignoreError('read saved settings')(e);
    return null;
  }
}
