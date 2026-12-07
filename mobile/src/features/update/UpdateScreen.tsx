import Constants from 'expo-constants';
import { Stack } from 'expo-router';
import { Check, Download, KeyRound, RotateCw, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatSize } from '../../core/format';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { canInstallPackages } from '../../core/native';
import { isUserCancel } from '../../core/userCancel';
import { Button, Group, Ring, Row, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import type { AppRelease } from './updateLogic';
import { cancelUpdate, downloadUpdate, installUpdate, isApkReady, runningDownload } from './updateService';
import { useSessionUpdate } from './useUpdate';

type Phase = { kind: 'available' } | { kind: 'downloading'; percent: number } | { kind: 'ready' } | { kind: 'failed'; reason: string } | { kind: 'permission' };

const failedPhase = (e: unknown): Phase => (isUserCancel(e) ? { kind: 'available' } : { kind: 'failed', reason: humanizeError(e) });

/** The release page: a ring (filling while downloading), the version, a card of facts and one pill button. */
export function UpdateScreen() {
  const release = useSessionUpdate();
  return (
    <>
      <Stack.Screen options={{ title: t('updateScreenTitle'), headerTitleAlign: 'center' }} />
      {release ? <ReleaseView release={release} /> : null}
    </>
  );
}

function ReleaseView({ release }: { release: AppRelease }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>(() => (runningDownload(release, () => {}) ? { kind: 'downloading', percent: 0 } : { kind: 'available' }));

  const onScreen = useRef(true);
  const progress = (percent: number) => setPhase((p) => (p.kind === 'downloading' ? { kind: 'downloading', percent } : p));
  // A download started before the page was reopened (or quietly on Wi-Fi) is picked up where it is.
  useEffect(() => {
    onScreen.current = true;
    const job = runningDownload(release, progress);
    if (job) {
      void job.then(
        () => onScreen.current && setPhase({ kind: 'ready' }),
        (e: unknown) => onScreen.current && setPhase(failedPhase(e)),
      );
    }
    return () => {
      onScreen.current = false;
    };
  }, [release]);
  // A copy fetched quietly on Wi-Fi is ready to install at once.
  useEffect(() => {
    let live = true;
    void isApkReady(release)
      .then((ready) => live && ready && setPhase((p) => (p.kind === 'available' ? { kind: 'ready' } : p)))
      .catch(ignoreError('check downloaded update'));
    return () => {
      live = false;
    };
  }, [release]);
  // Coming back from Android's "install unknown apps" switch: offer Install once it is on.
  useEffect(() => {
    if (phase.kind !== 'permission') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void canInstallPackages()
        .then((ok) => ok && setPhase({ kind: 'ready' }))
        .catch(ignoreError('check install permission'));
    });
    return () => sub.remove();
  }, [phase.kind]);

  const fail = (e: unknown) => setPhase(failedPhase(e));

  async function install() {
    try {
      const outcome = await installUpdate(release);
      if (outcome === 'needsPermission') setPhase({ kind: 'permission' });
      else if (outcome === 'failed') setPhase({ kind: 'failed', reason: t('couldNotOpenInstaller') });
      else setPhase({ kind: 'ready' });
    } catch (e) {
      fail(e);
    }
  }

  /** Downloads the build (checked against its hash) and hands it to the system installer. */
  async function update() {
    setPhase({ kind: 'downloading', percent: 0 });
    try {
      await downloadUpdate(release, progress);
    } catch (e) {
      fail(e);
      return;
    }
    // The installer does not open over a page the owner moved to.
    if (onScreen.current) await install();
  }

  const size = formatSize(release.size);
  const line = {
    available: t('updateStateAvailable', { size }),
    downloading: t('updateStateDownloading'),
    ready: t('updateStateReady'),
    failed: phase.kind === 'failed' ? phase.reason : '',
    permission: t('installPermissionNeeded'),
  }[phase.kind];
  const action = {
    available: { label: t('updateAction'), Icon: Download, run: () => void update() },
    downloading: { label: t('cancelButton'), Icon: X, run: () => void cancelUpdate(release).catch(ignoreError('cancel update download')) },
    ready: { label: t('updateInstallAction'), Icon: Check, run: () => void install() },
    failed: { label: t('retryButton'), Icon: RotateCw, run: () => void update() },
    permission: { label: t('updateOpenSettingsAction'), Icon: KeyRound, run: () => void install() },
  }[phase.kind];
  const HeroIcon = { available: Download, downloading: Download, ready: Check, failed: RotateCw, permission: KeyRound }[phase.kind];
  const heroColor = phase.kind === 'failed' ? c.stop : phase.kind === 'ready' ? c.go : c.onSurface;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingBottom: Spacing.md }}>
        <View style={{ alignItems: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.md, paddingTop: Spacing.xs }}>
          {phase.kind === 'downloading' ? (
            <Ring percent={phase.percent} label={t('downloadingUpdate', { percent: phase.percent })}>
              <Text style={LumenType.ringFigure}>{t('trPercent', { percent: phase.percent })}</Text>
              <Text style={LumenType.note} muted>
                {t('updateOfSize', { size })}
              </Text>
            </Ring>
          ) : (
            <Ring percent={phase.kind === 'available' || phase.kind === 'permission' ? undefined : 100} tone={phase.kind === 'failed' ? 'stop' : phase.kind === 'ready' ? 'go' : 'ink'} label={line}>
              <HeroIcon size={40} color={heroColor} />
            </Ring>
          )}
          <Text accessibilityRole="header" style={[LumenType.appbar, { marginTop: Spacing.sm }]}>
            {t('updateVersion', { version: release.versionName })}
          </Text>
          <Text accessibilityRole={phase.kind === 'failed' ? 'alert' : undefined} style={[LumenType.note, { textAlign: 'center' }]} color={phase.kind === 'failed' ? c.stop : c.onSurfaceVariant}>
            {line}
          </Text>
        </View>
        <Group title={t('updateThisRelease')}>
          <Row title={t('updateInstalled')} subtitle={t('updateVersion', { version: Constants.expoConfig?.version ?? '' })} />
          <Row title={t('updateDownloadSize')} subtitle={size} />
        </Group>
      </ScrollView>
      <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, paddingBottom: insets.bottom + Spacing.md }}>
        <Button label={action.label} renderIcon={(k) => <action.Icon size={20} color={k} />} onPress={action.run} />
      </View>
    </View>
  );
}
