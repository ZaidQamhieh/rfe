import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { ignoreError } from '../../core/log';
import { readLastHostId } from '../../features/hosts/activeSelection';
import { AddedView } from '../../features/pairing/GettingInViews';
import { t } from '../../i18n';
import { hostStore, keyValue } from '../../services';
import { useActiveHost } from '../../state/activeHost';

/** Shown over Home once a computer has been added: its name and one button into its files. */
export default function Added() {
  const router = useRouter();
  const { name, limited } = useLocalSearchParams<{ name: string; limited?: string }>();
  return (
    <>
      <Stack.Screen options={{ headerShown: false, title: t('pairedWith', { name }) }} />
      <AddedView
        name={name}
        limited={limited === '1'}
        onOpen={async () => {
          // Pairing stored the new computer as opened last; Files needs it as the active one.
          try {
            const [hosts, id] = await Promise.all([hostStore.listHosts(), readLastHostId(keyValue)]);
            const host = hosts.find((h) => h.id === id);
            if (host) useActiveHost.getState().setActive({ host, health: null });
          } catch (e) {
            ignoreError('pair added: select computer')(e);
          }
          router.dismissTo('/');
          router.navigate('/files');
        }}
      />
    </>
  );
}
