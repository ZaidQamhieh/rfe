import { relativeOrDate } from '../../core/format';
import type { Host } from '../../core/models/host';
import { OfflineBanner } from '../../design/components';
import { t } from '../../i18n';
import { useHostOffline } from '../hosts/useHostStatus';

/**
 * The banner over cached folder contents; adds how long ago the computer answered once a check confirms it is offline.
 * Given [cachedAt], it says how old the listing on screen is.
 */
export function OfflineHostBanner({ host, cachedAt }: { host: Host; cachedAt?: Date | null }) {
  const { offline, status } = useHostOffline(host);
  if (cachedAt) return <OfflineBanner text={t('offlineBannerCachedAt', { status: offline ? status : t('offlineStatus'), time: relativeOrDate(cachedAt) })} />;
  return <OfflineBanner text={offline ? t('offlineBannerCached', { status }) : t('offlineBannerText')} />;
}
