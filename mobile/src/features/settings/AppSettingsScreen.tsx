import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GB, formatSize } from '../../core/format';
import { authenticate } from '../../core/security/deviceAuth';
import type { ThemeMode } from '../../core/settings/settings';
import { ChoiceDialog, Emoji, Group, MockupSwitch, Pressable, RadioCard, Row, SectionLabel, useToast, type EmojiName } from '../../design/components';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { useSettings } from '../../state/settings';

const THEMES: ThemeMode[] = ['system', 'light', 'dark'];
/** Low disk warning choices; 0 turns the warning off. */
const LOW_DISK = [0, GB, 5 * GB, 10 * GB];

function SwitchRow({ emoji, title, subtitle, value, onChange }: { emoji: EmojiName; title: string; subtitle: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityLabel={title} accessibilityState={{ checked: value }} pressedScale={1}>
      <Row lead={<Emoji name={emoji} size={28} />} title={title} subtitle={subtitle} trailing={<MockupSwitch value={value} />} />
    </Pressable>
  );
}

/** Settings of the app itself (not of one computer): theme, app lock, how folders are listed and the disk warning. */
export function AppSettingsScreen() {
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const app = useSettings((s) => s.state.app);
  const setApp = useSettings((s) => s.setApp);
  const [picking, setPicking] = useState<'density' | 'disk' | null>(null);
  const diskLabel = (bytes: number) => (bytes > 0 ? formatSize(bytes) : t('switchOff'));
  const densityLabel = app.density === 'compact' ? t('compactLabel') : t('comfortableLabel');

  // Turning the lock on asks for the screen lock first, so a phone that has none cannot lock itself out.
  const setLock = async (on: boolean) => {
    if (on) {
      const outcome = await authenticate(t('unlockReason'));
      if (outcome === 'unavailable') toast.error(t('appLockNeedsScreenLock'));
      if (outcome !== 'success') return;
    }
    await setApp('appLockEnabled', on);
  };

  return (
    <>
      <Stack.Screen options={{ title: t('appSettingsTitle') }} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + Spacing.lg }}>
        <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
          <SectionLabel title={t('themeSection')} />
          <RadioCard
            options={[{ label: t('themeSystem') }, { label: t('themeLight') }, { label: t('themeDark') }]}
            selectedIndex={THEMES.indexOf(app.themeMode)}
            onChange={(i) => void setApp('themeMode', THEMES[i])}
          />
        </View>
        <Group title={t('securitySection')}>
          <SwitchRow emoji="lock" title={t('appLockLabel')} subtitle={t('appLockHint')} value={app.appLockEnabled} onChange={(v) => void setLock(v)} />
        </Group>
        <Group title={t('browsingSection')}>
          <Row lead={<Emoji name="card_index_dividers" size={28} />} title={t('densityLabel')} subtitle={densityLabel} onPress={() => setPicking('density')} />
          <SwitchRow emoji="folder" title={t('foldersFirstLabel')} subtitle={t('foldersFirstHint')} value={app.foldersFirst} onChange={(v) => void setApp('foldersFirst', v)} />
          <SwitchRow emoji="spiral_notepad" title={t('hideDotfilesLabel')} subtitle={t('hideDotfilesHint')} value={app.visibility.hideDotfiles} onChange={(v) => void setApp('visibility', { ...app.visibility, hideDotfiles: v })} />
          <SwitchRow emoji="antenna_bars" title={t('cellularPreviewLabel')} subtitle={t('cellularPreviewHint')} value={app.preloadPreviewOnCellular} onChange={(v) => void setApp('preloadPreviewOnCellular', v)} />
        </Group>
        <Group title={t('warningsAboutSection')}>
          <Row lead={<Emoji name="drive" size={28} />} title={t('lowDiskSetting')} subtitle={diskLabel(app.lowDiskThresholdBytes)} onPress={() => setPicking('disk')} />
          <Row lead={<Emoji name="info" size={28} />} title={t('aboutAppLabel')} subtitle={Constants.expoConfig?.version ?? ''} />
        </Group>
      </ScrollView>
      <ChoiceDialog
        visible={picking === 'density'}
        title={t('densityLabel')}
        options={[{ value: 'comfortable', label: t('comfortableLabel') }, { value: 'compact', label: t('compactLabel') }]}
        onChoose={(v) => {
          setPicking(null);
          void setApp('density', v === 'compact' ? 'compact' : 'comfortable');
        }}
        onDismiss={() => setPicking(null)}
      />
      <ChoiceDialog
        visible={picking === 'disk'}
        title={t('lowDiskSetting')}
        options={LOW_DISK.map((b) => ({ value: String(b), label: diskLabel(b) }))}
        onChoose={(v) => {
          setPicking(null);
          void setApp('lowDiskThresholdBytes', Number(v));
        }}
        onDismiss={() => setPicking(null)}
      />
    </>
  );
}
