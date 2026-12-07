import { Stack } from 'expo-router';
import { Check, Pause } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { AppBarIconButton, Group, Ring, Row, Text, useToast } from '../../../design/components';
import { LumenType } from '../../../design/lumen';
import { useScheme } from '../../../design/theme';
import { Spacing } from '../../../design/tokens';
import { formatSize } from '../../../core/format';
import { humanizeError } from '../../../core/humanizeError';
import { transfers, type TransferRecord } from '../../../core/native';
import { t } from '../../../i18n';
import { useHosts } from '../../hosts/useHosts';
import { PauseSheet } from '../PauseSheet';
import { BackupPage, Hero, Thumb } from '../parts';
import { isBackupUpload, toFileUri, type PauseChoice } from '../photoBackupLogic';
import { pauseBackup } from '../photoBackupService';

const SAMPLE_MS = 1000;
const SHOWN = 30;
const BAR = 4;
const ACTIVE: ReadonlySet<string> = new Set(['RUNNING', 'QUEUED', 'PAUSED']);

/** The backup uploads under way, plus those that finished while the page was open. */
function useCopying() {
  const [records, setRecords] = useState<TransferRecord[]>([]);
  const [speed, setSpeed] = useState(0);
  const seen = useRef(new Set<string>());
  const sample = useRef<{ at: number; bytes: number } | null>(null);
  const read = useCallback(async () => {
    const all = (await transfers.list()).filter(isBackupUpload);
    for (const r of all) if (ACTIVE.has(r.state)) seen.current.add(r.id);
    const mine = all.filter((r) => seen.current.has(r.id));
    const bytes = mine.reduce((n, r) => n + r.received, 0);
    const at = Date.now();
    const before = sample.current;
    if (before && at - before.at >= SAMPLE_MS / 2) setSpeed(Math.max(0, ((bytes - before.bytes) * 1000) / (at - before.at)));
    sample.current = { at, bytes };
    setRecords(mine);
  }, []);
  useEffect(() => {
    const tick = () => void read().catch(() => undefined);
    tick();
    const timer = setInterval(tick, SAMPLE_MS);
    return () => clearInterval(timer);
  }, [read]);
  return { records, speed };
}

export function CopyingPage() {
  const c = useScheme();
  const toast = useToast();
  const hosts = useHosts();
  const { records, speed } = useCopying();
  const [pausing, setPausing] = useState(false);

  const total = records.reduce((n, r) => n + Math.max(r.total, r.received), 0);
  const sent = records.reduce((n, r) => n + (r.state === 'DONE' ? Math.max(r.total, r.received) : r.received), 0);
  const left = records.filter((r) => ACTIVE.has(r.state)).length;
  const percent = total > 0 ? Math.round((sent / total) * 100) : left === 0 ? 100 : 0;
  const minutes = speed > 0 ? Math.max(1, Math.ceil((total - sent) / speed / 60)) : 0;
  const computer = hosts?.find((h) => h.id === records[0]?.hostId)?.label ?? '';
  const heading = left === 0 ? t('pbNothingCopying') : minutes > 0 ? t('pbMinutesLeft', { count: minutes }) : t('backingUpPhotos', { count: left });
  const line = left === 0 ? undefined : speed > 0 ? t('pbComputerSpeed', { computer, speed: formatSize(speed) }) : computer;

  async function pause(choice: PauseChoice) {
    setPausing(false);
    try {
      await pauseBackup(choice);
    } catch (e) {
      toast.error(t('backupFailed', { error: humanizeError(e) }));
    }
  }

  // What is moving comes first, then what waits, then what arrived.
  const order = ['RUNNING', 'QUEUED', 'PAUSED', 'FAILED', 'DONE'];
  const rows = [...records].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)).slice(0, SHOWN);
  return (
    <BackupPage>
      <Stack.Screen
        options={{
          headerRight: left > 0 ? () => (
            <AppBarIconButton label={t('pbPause')} onPress={() => setPausing(true)}>
              <Pause size={22} color={c.onSurface} />
            </AppBarIconButton>
          ) : undefined,
        }}
      />
      <Hero heading={heading} line={line}>
        <Ring percent={percent} tone={left === 0 ? 'go' : 'ink'} label={heading}>
          <Text style={LumenType.ringFigure}>{t('trPercent', { percent })}</Text>
        </Ring>
      </Hero>
      {rows.length > 0 ? (
        <Group>
          {rows.map((r) => {
            const part = r.total > 0 ? r.received / r.total : 0;
            const state = r.state === 'DONE' ? '' : r.state === 'RUNNING' ? '' : r.state === 'FAILED' ? t('pbFailedWord') : t('pbWaitingWord');
            return (
              <View key={r.id}>
                <Row
                  lead={<Thumb uri={r.state === 'DONE' ? null : toFileUri(r.destPath)} />}
                  title={r.remotePath.split('/').pop() ?? r.remotePath}
                  subtitle={[formatSize(Math.max(r.total, r.received)), state].filter(Boolean).join(' · ')}
                  trailing={r.state === 'DONE' ? <Check size={20} color={c.go} /> : undefined}
                />
                {r.state === 'RUNNING' ? (
                  <View style={{ height: BAR, borderRadius: BAR / 2, backgroundColor: c.fill2, marginHorizontal: Spacing.md, marginBottom: Spacing.sm }}>
                    <View style={{ height: BAR, borderRadius: BAR / 2, backgroundColor: c.onSurface, width: `${Math.min(100, Math.round(part * 100))}%` }} />
                  </View>
                ) : null}
              </View>
            );
          })}
        </Group>
      ) : null}
      <PauseSheet visible={pausing} onClose={() => setPausing(false)} onPick={(choice) => void pause(choice)} />
    </BackupPage>
  );
}
