import { useRouter } from 'expo-router';
import { ChevronRight, Download, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Pressable, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { isUpdateAvailable } from './updateLogic';
import { dismissedCode, dismissUpdate } from './updateService';
import { useSessionUpdate } from './useUpdate';

/** A dismissible card on Home when a newer build exists; it opens the release page. A dismissal holds until an even newer build. */
export function UpdateBanner() {
  const c = useScheme();
  const router = useRouter();
  const release = useSessionUpdate();
  const [dismissed, setDismissed] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    void dismissedCode().then((n) => live && setDismissed(n));
    return () => {
      live = false;
    };
  }, []);
  if (!release || dismissed === null || !isUpdateAvailable(dismissed, release)) return null;
  const title = t('updateAvailable', { version: release.versionName });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: Spacing.md, marginBottom: Spacing.sm, backgroundColor: c.surfaceContainerLowest, borderRadius: Radii.card, paddingLeft: Spacing.md3 }}>
      <Pressable onPress={() => router.push('/update')} accessibilityRole="button" accessibilityLabel={title} style={{ flex: 1, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.md }}>
        <Download size={24} color={c.onSurface} />
        <Text style={[LumenType.rowTitle, { flex: 1 }]}>{title}</Text>
        <ChevronRight size={20} color={c.onSurfaceVariant} />
      </Pressable>
      <Pressable
        onPress={() => {
          setDismissed(release.versionCode);
          void dismissUpdate(release.versionCode);
        }}
        accessibilityRole="button"
        accessibilityLabel={t('dismissButton')}
        style={{ width: 48, height: 48, marginRight: Spacing.sm, alignItems: 'center', justifyContent: 'center' }}
      >
        <X size={20} color={c.onSurfaceVariant} />
      </Pressable>
    </View>
  );
}
