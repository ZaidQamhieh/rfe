import { PermissionsAndroid, Platform } from 'react-native';

import { ignoreError } from '../../core/log';

/** Android 13 shows no transfer progress until the app may notify. The system asks once and then stays quiet. */
export function askToNotify(): void {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(ignoreError('ask to notify'));
}
