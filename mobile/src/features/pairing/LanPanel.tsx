import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { mergeDiscovered, type DiscoveredAgent } from '../../core/discovery';
import type { Host } from '../../core/models/host';
import { ignoreError } from '../../core/log';
import { scanLan, stopLanScan } from '../../core/native';
import { Button, Emoji, Group, Row, SectionLabel, Text } from '../../design/components';
import { LumenSize, LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { t } from '../../i18n';
import { Spacing } from '../../design/tokens';
import { Radar } from './art';
import { savedHostAt } from './savedComputers';

export type LanScan = { agents: DiscoveredAgent[]; scanning: boolean; searched: boolean; failed: boolean; toggle: () => Promise<void> };

/** Local-network discovery state: one search at a time, stopped when the screen goes away. [toggle] starts or stops a search. */
export function useLanScan(): LanScan {
  const [agents, setAgents] = useState<DiscoveredAgent[]>([]);
  const [scanning, setScanning] = useState(false);
  const [searched, setSearched] = useState(false);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);
  const scanningRef = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (scanningRef.current) stopLanScan().catch(ignoreError('stop LAN scan'));
    };
  }, []);

  const toggle = useCallback(async () => {
    if (scanningRef.current) {
      await stopLanScan().catch(ignoreError('stop LAN scan'));
      return;
    }
    scanningRef.current = true;
    setScanning(true);
    setSearched(true);
    setFailed(false);
    setAgents([]);
    try {
      // Each computer is listed the moment it answers; the final list only fills in any that were missed.
      const found = await scanLan((a) => {
        if (live.current) setAgents((cur) => mergeDiscovered(cur, a));
      });
      if (live.current) setAgents((cur) => found.reduce((list, a) => mergeDiscovered(list, a), cur));
    } catch {
      if (live.current) setFailed(true);
    } finally {
      scanningRef.current = false;
      if (live.current) setScanning(false);
    }
  }, []);

  return { agents, scanning, searched, failed, toggle };
}

/**
 * "On this Wi-Fi": a radar while looking, then one card row per computer found, each with a Connect button, plus a quiet
 * line for nothing found or a failed search and a text button to search again. Only names are shown, never addresses. A
 * computer that is already in [saved] reads "Already added" in place of the button, so it cannot be added a second time.
 */
export function LanPanel({ scan, onSelect, saved = [] }: { scan: LanScan; onSelect: (authority: string) => void; saved?: readonly Host[] }) {
  const c = useScheme();
  const { agents, scanning, searched, failed } = scan;
  const note = (text: string) => (
    <Text style={[LumenType.meta, { paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm, textAlign: 'center' }]} color={c.onSurfaceVariant}>
      {text}
    </Text>
  );
  return (
    <View>
      <View style={{ paddingHorizontal: Spacing.md }}>
        <SectionLabel title={t('giOnWifi')} />
      </View>
      <Radar scanning={scanning} found={agents.length} />
      {scanning ? (
        <View accessibilityRole="progressbar" accessibilityLabel={t('giSearching')}>
          {note(t('giSearching'))}
        </View>
      ) : null}
      {failed ? note(t('giSearchFailed')) : null}
      {!failed && !scanning && searched && agents.length === 0 ? note(t('giNoneFound')) : null}
      {agents.length > 0 ? (
        <Group>
          {agents.map((a) => {
            const known = savedHostAt(saved, a.authority) !== undefined;
            return (
              <Row
                key={a.authority}
                lead={<Emoji name="monitor" size={32} />}
                title={a.name}
                subtitle={known ? t('giAlreadyAdded') : t('giRfeRunning')}
                trailing={known ? <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md }]} color={c.onSurfaceVariant}>{t('giAdded')}</Text> : <Button size="s" kind="neutral" label={t('giConnect')} onPress={() => onSelect(a.authority)} />}
              />
            );
          })}
        </Group>
      ) : null}
      <View style={{ minHeight: LumenSize.actionHeightSmall, alignItems: 'center', justifyContent: 'center' }}>
        {!scanning && searched ? <Button size="s" kind="text" label={t('giSearchAgain')} onPress={() => void scan.toggle()} /> : null}
      </View>
    </View>
  );
}
