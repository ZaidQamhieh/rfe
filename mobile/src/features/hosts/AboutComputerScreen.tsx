import { Stack, useRouter } from 'expo-router';
import { ScrollView, View } from 'react-native';

import type { Host } from '../../core/models/host';
import { Disclosure, Emoji, Group, RingHero, Text, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { t } from '../../i18n';
import { NavRow } from '../settings/parts';
import { useHostOffline } from './useHostStatus';
import { useWaking, wakeHost } from './useWorkspaces';
import { HOST_ROUTES } from './computerMenuLogic';
import { Spacing } from '../../design/tokens';

/** The technical facts of a computer worth showing, each with its label; absent ones are left out. */
function technicalFacts(host: Host): { label: string; value: string }[] {
  const facts: [string, string | undefined][] = [
    [t('aboutComputerTechAddress'), host.address],
    [t('aboutComputerTechTailscale'), host.tailscaleAddress],
    [t('aboutComputerTechInternet'), host.internetAddress],
    [t('aboutComputerTechMac'), host.macAddress],
  ];
  return facts.filter((f): f is [string, string] => !!f[1]).map(([label, value]) => ({ label, value }));
}

/**
 * About this computer: where the less common things about one computer live (its settings, how the phone connects, the
 * identity check, wake-on-LAN, bookmarks). Addresses sit under a "Technical details" fold that starts closed.
 * While the computer is offline, the rows that need it say what they can still show.
 */
export function AboutComputerScreen({ host }: { host: Host }) {
  const router = useRouter();
  const toast = useToast();
  const waking = useWaking(host.id);
  const { offline, status } = useHostOffline(host);
  const hostRoute = (pathname: string) => router.push({ pathname, params: { id: host.id } } as never);
  const facts = technicalFacts(host);
  return (
    <ScrollView contentContainerStyle={{ paddingTop: Spacing.md2, paddingBottom: 48 }}>
      <Stack.Screen options={{ title: t('computerMenuAbout') }} />
      <RingHero icon={<Emoji name="desktop_computer" size={40} off={offline} />} title={host.label} line={offline ? status : t('onlineStatus')} />
      <Group>
        <NavRow thing="gear" title={t('aboutComputerSettings')} subtitle={t(offline ? 'aboutComputerSettingsOffline' : 'aboutComputerSettingsHint')} onPress={() => hostRoute(HOST_ROUTES.settings)} />
        <NavRow thing="antenna_bars" title={t('aboutComputerConnection')} subtitle={t('aboutComputerConnectionHint')} onPress={() => hostRoute(HOST_ROUTES.connect)} />
        <NavRow thing="key" title={t('aboutComputerTrust')} subtitle={t(offline ? 'aboutComputerTrustOffline' : 'aboutComputerTrustHint')} onPress={() => hostRoute(HOST_ROUTES.trust)} />
        {host.macAddress ? <NavRow thing="electric_plug" title={t('aboutComputerWake')} subtitle={t(waking ? 'aboutComputerWaking' : 'aboutComputerWakeHint')} onPress={() => void wakeHost(host, toast)} /> : null}
      </Group>
      <View style={{ marginTop: Spacing.md3, paddingHorizontal: Spacing.md }}>
        <Disclosure label={t('aboutComputerTechnical')}>
          {facts.map((f) => (
            <View key={f.label}>
              <Text style={LumenType.meta} muted>
                {f.label}
              </Text>
              <Text style={LumenType.name} selectable>
                {f.value}
              </Text>
            </View>
          ))}
        </Disclosure>
      </View>
    </ScrollView>
  );
}
