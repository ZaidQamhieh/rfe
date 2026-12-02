import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';

import { Button, PageHead, Text, useToast } from '../../design/components';
import { humanizeError } from '../../core/humanizeError';
import { t } from '../../i18n';
import { StackTopBar } from '../hosts/LumenRows';
import { AccountForm } from './AccountForm';
import { pairingDeps } from '../../services';
import { probeAccountsOn } from './pairingService';
import { AccountServerForm } from './AccountServerForm';
import { Spacing } from '../../design/tokens';

const COPY = {
  login: { title: () => t('loginTab'), context: t('loginContext'), subtitle: t('loginSubtitle') },
  server: { title: () => t('accountServerTitle'), context: t('loginContext'), subtitle: t('accountServerSubtitle') },
  register: { title: () => t('registerTab'), context: t('registerContext'), subtitle: t('registerSubtitle') },
} as const;

/**
 * Shown instead of the account form when the computer has accounts off: says so and offers the two ways to pair that
 * need no account, scanning its code with the camera or asking the computer at [address] to allow this phone.
 */
function AccountsOff({ address }: { address: string }) {
  const router = useRouter();
  return (
    <View style={{ gap: Spacing.md }}>
      <Text style={{ fontSize: 15, lineHeight: 22 }}>{t('accountsOffNotice')}</Text>
      <Button label={t('giScanCode')} kind="filled" onPress={() => router.replace('/pair/scan')} />
      <Button label={t('giAskComputer')} kind="neutral" onPress={() => router.replace({ pathname: '/pair/request', params: { address } })} />
    </View>
  );
}

/** Renders the login, register or server sign-in screen for the given mode. */
export function AccountScreen({ mode }: { mode: 'login' | 'register' | 'server' }) {
  const router = useRouter();
  const toast = useToast();
  const { address, code } = useLocalSearchParams<{ address?: string; code?: string }>();
  const copy = COPY[mode];
  // The address of a computer found to have accounts off, which hides the form; null (the form stays) otherwise,
  // including when that check cannot run.
  const [accountsOffAt, setAccountsOffAt] = useState<string | null>(null);
  useEffect(() => {
    if (mode === 'server' || !address) return;
    let live = true;
    void probeAccountsOn(pairingDeps, address).then(
      (on) => {
        if (live && on === false) setAccountsOffAt(address);
      },
      (e) => {
        if (live) toast.error(humanizeError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [mode, address, toast]);
  const onPaired = (label: string) => {
    toast.success(t('pairedWith', { name: label }));
    router.dismissTo('/');
  };
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ headerShown: false, title: copy.title() }} />
      <StackTopBar context={copy.context} />
      <ScrollView contentContainerStyle={{ paddingBottom: Spacing.xl }} keyboardShouldPersistTaps="handled">
        <PageHead title={copy.title()} subtitle={copy.subtitle} />
        <View style={{ paddingHorizontal: 18 }}>
          {accountsOffAt !== null ? (
            <AccountsOff address={accountsOffAt} />
          ) : mode === 'server' ? (
            <AccountServerForm prefillAddress={address} onPaired={onPaired} />
          ) : (
            <AccountForm mode={mode} prefillAddress={address} prefillCode={code} onPaired={onPaired} onAccountsOff={setAccountsOffAt} />
          )}
        </View>
      </ScrollView>
    </View>
  );
}
