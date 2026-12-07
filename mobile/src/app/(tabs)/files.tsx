import { useRouter } from 'expo-router';
import { House } from 'lucide-react-native';
import { useCallback } from 'react';
import { View } from 'react-native';

import { Button, Emoji, StatePage, TopBar } from '../../design/components';
import { ExplorerScreen } from '../../features/explorer/ExplorerScreen';
import { HostRootView } from '../../features/explorer/HostRootView';
import { t } from '../../i18n';
import { useActiveHost } from '../../state/activeHost';

/** Files tab: pick a host on the Devices tab, then a shared root, then browse. */
export default function Files() {
  const router = useRouter();
  const active = useActiveHost((s) => s.active);
  const setActive = useActiveHost((s) => s.setActive);

  const onSelectRoot = useCallback(
    (rootPath: string, initialPath?: string) => {
      const cur = useActiveHost.getState().active;
      if (!cur) return;
      setActive({ ...cur, rootPath, initialPath });
    },
    [setActive],
  );

  // Back from the top of a shared folder returns to Home (the mockup has no shared-folders screen between). An unrestricted Unix host
  // opens straight at "/", which has nothing above it.
  const leaveRoot = useCallback(() => {
    const cur = useActiveHost.getState().active;
    if (cur) setActive({ ...cur, rootPath: undefined, initialPath: undefined });
    router.navigate('/');
  }, [setActive, router]);

  if (!active) {
    return (
      <View style={{ flex: 1 }}>
        <TopBar context={t('filesTabTitle')} />
        <StatePage icon={<Emoji name="desktop_computer" size={40} />} title={t('filesTabSelect')}>
          <Button size="lg" kind="filled" label={t('filesTabGoHome')} renderIcon={(k) => <House size={20} color={k} />} onPress={() => router.navigate('/')} />
        </StatePage>
      </View>
    );
  }
  if (active.rootPath) return <ExplorerScreen key={`${active.host.id}:${active.rootPath}:${active.initialPath ?? ''}`} host={active.host} rootPath={active.rootPath} initialPath={active.initialPath} onLeaveRoot={active.rootPath === '/' ? undefined : leaveRoot} />;
  return <HostRootView key={`${active.host.id}:${active.initialPath ?? ''}`} host={active.host} health={active.health} initialPath={active.initialPath} onSelectRoot={onSelectRoot} />;
}
