import { useAutoRetry } from '../features/transfers/useAutoRetry';
import { useRelayCopy } from '../features/transfers/useRelayCopy';
import { usePendingChanges } from '../features/transfers/usePendingChanges';
import { Stack } from 'expo-router';
import { ShareIntentProvider } from 'expo-share-intent';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useEffect } from 'react';

import { DialogHost, ToastProvider } from '../design/components';
import { ThemeProvider, useScheme } from '../design/theme';
import { FontFamily } from '../design/tokens';
import { ignoreError } from '../core/log';
import { t } from '../i18n';
import { ensureBackgroundTask } from '../features/background/backgroundTask';
import { watchPhotoBackup } from '../features/photoBackup/photoBackupService';
import { LockGate } from '../features/security/LockGate';
import { ShareRouter } from '../features/share/ShareRouter';
import { clientForHost, ensureLegacyImport, pairingDeps } from '../services';
import { syncFederatedRenewals } from '../features/pairing/federatedRenewal';
import { useCollections } from '../state/collections';
import { useSettings } from '../state/settings';
import { AudioDock } from '../features/audio/AudioDock';

function Shell() {
  const c = useScheme();
  useAutoRetry();
  useRelayCopy();
  usePendingChanges();
  return (
    <>
      <StatusBar style={c.dark ? 'light' : 'dark'} />
      <ShareRouter />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.surface },
          headerTintColor: c.onSurface,
          headerTitleStyle: { fontFamily: FontFamily.medium, fontSize: 20 },
          headerTitleAlign: 'center',
          headerShadowVisible: false,
          contentStyle: { backgroundColor: c.surface },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding" options={{ headerShown: false }} />
        <Stack.Screen name="workspaces" options={{ headerShown: false }} />
        <Stack.Screen name="pair/index" options={{ title: t('addComputerTitle') }} />
        <Stack.Screen name="pair/scan" options={{ headerShown: false }} />
        <Stack.Screen name="share" options={{ title: t('shareTitle') }} />
        <Stack.Screen name="pair/request" options={{ title: t('pairRequestTitle') }} />
        <Stack.Screen name="pair/login" options={{ title: t('loginTab') }} />
        <Stack.Screen name="pair/account-server" options={{ title: t('accountServerTitle') }} />
        <Stack.Screen name="pair/register" options={{ title: t('registerTab') }} />
        <Stack.Screen name="pair/added" options={{ headerShown: false }} />
        <Stack.Screen name="settings/photo-backup" options={{ title: t('photoBackupTitle') }} />
        <Stack.Screen name="settings/backup/[page]" options={{ title: t('photoBackupTitle') }} />
        <Stack.Screen name="trash" options={{ title: t('trashTitle') }} />
        <Stack.Screen name="dual" options={{ title: t('dualTitle') }} />
        <Stack.Screen name="update" options={{ title: t('updateScreenTitle') }} />
        <Stack.Screen name="settings/index" options={{ title: t('appSettingsTitle') }} />
        <Stack.Screen name="host/[id]/about" options={{ title: t('computerMenuAbout') }} />
        <Stack.Screen name="host/[id]/settings" options={{ title: t('settingsTitle') }} />
        <Stack.Screen name="host/[id]/usage" options={{ title: t('usageTitle') }} />
        <Stack.Screen name="host/[id]/apps" options={{ title: t('hostAppsTitle') }} />
        <Stack.Screen name="host/[id]/connect" options={{ title: t('aboutComputerConnection') }} />
        <Stack.Screen name="host/[id]/trust" options={{ title: t('trustTitle') }} />
        <Stack.Screen name="search" options={{ headerShown: false }} />
        <Stack.Screen name="host/[id]/search" options={{ headerShown: false }} />
        <Stack.Screen name="preview" options={{ headerShown: false }} />
        <Stack.Screen name="edit" options={{ headerShown: false }} />
      </Stack>
      <AudioDock />
    </>
  );
}

export default function RootLayout() {
  const settings = useSettings((s) => s.state.app);
  const load = useSettings((s) => s.load);
  const loadCollections = useCollections((s) => s.load);
  useEffect(() => {
    // Runs the legacy import, ignoring its errors, then loads settings and collections.
    ensureLegacyImport().catch(ignoreError('legacy import')).finally(() => {
      void load();
      void loadCollections();
    });
  }, [load, loadCollections]);
  useEffect(() => watchPhotoBackup(), []);
  // Renews sign-ins made through an account server while the app runs.
  useEffect(() => {
    void syncFederatedRenewals({ pairing: pairingDeps, clientFor: clientForHost });
  }, []);
  useEffect(() => {
    void ensureBackgroundTask();
  }, []);
  return (
    <ShareIntentProvider>
    <SafeAreaProvider>
      <ThemeProvider mode={settings.themeMode}>
        <ToastProvider>
          <DialogHost>
            <LockGate>
              <Shell />
            </LockGate>
          </DialogHost>
        </ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
    </ShareIntentProvider>
  );
}
