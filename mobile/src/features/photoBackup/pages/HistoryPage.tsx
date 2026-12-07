import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button, Group, Row, Text, useToast } from '../../../design/components';
import { LumenType } from '../../../design/lumen';
import { useScheme } from '../../../design/theme';
import { Spacing } from '../../../design/tokens';
import { humanizeError } from '../../../core/humanizeError';
import { transfers, type TransferRecord } from '../../../core/native';
import { t } from '../../../i18n';
import { BackupPage, Block, Note, RowEmoji } from '../parts';
import { transferErrorMessage } from '../../transfers/transferLogic';
import { dayKey, isBackedUp, isBackupUpload, type BackupHistory, type DayCount } from '../photoBackupLogic';
import { photoBackupStore, retryBackupUpload } from '../photoBackupService';
import { clockTime, monthName, shortDate } from '../when';

const DOT = 12;

const counts = (d: Pick<DayCount, 'photos' | 'videos'>) =>
  [d.photos > 0 ? t('albumPhotoCount', { count: d.photos }) : null, d.videos > 0 ? t('pbVideoCount', { count: d.videos }) : null].filter(Boolean).join(', ');

export function HistoryPage() {
  const c = useScheme();
  const toast = useToast();
  const [history, setHistory] = useState<BackupHistory>({});
  const [failed, setFailed] = useState<TransferRecord[]>([]);
  const [now] = useState(() => new Date());

  const read = useCallback(
    () =>
      Promise.all([photoBackupStore.history(), transfers.list()]).then(([days, records]) => {
        setHistory(days);
        setFailed(records.filter((r) => isBackupUpload(r) && r.state === 'FAILED' && !isBackedUp(r)));
      }),
    [],
  );
  useEffect(() => {
    void read().catch(() => undefined);
    return transfers.subscribe((r) => {
      if (r.state === 'DONE' || r.state === 'FAILED') void read().catch(() => undefined);
    });
  }, [read]);

  async function retry(records: TransferRecord[]) {
    try {
      for (const r of records) await retryBackupUpload(r);
      await read();
    } catch (e) {
      toast.error(t('backupFailed', { error: humanizeError(e) }));
    }
  }

  const week = Array.from({ length: 7 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i));
  const month = dayKey(now).slice(0, 7);
  const inMonth = Object.entries(history)
    .filter(([key]) => key.startsWith(month))
    .reduce((n, [, d]) => ({ photos: n.photos + d.photos, videos: n.videos + d.videos }), { photos: 0, videos: 0 });
  const recent = Object.entries(history).sort(([a], [b]) => b.localeCompare(a));
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const dayTitle = (key: string, at: number) => (key === dayKey(now) ? t('todayLabel') : key === yesterday ? t('yesterdayLabel') : shortDate(new Date(at)));
  return (
    <BackupPage>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: Spacing.md2, paddingTop: Spacing.md }}>
        {week.map((d) => {
          const on = history[dayKey(d)] !== undefined;
          return <View key={dayKey(d)} accessibilityLabel={t(on ? 'pbDayCopied' : 'pbDayEmpty', { day: shortDate(d) })} style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: on ? c.go : c.fill2 }} />;
        })}
      </View>
      <Text muted style={[LumenType.note, { textAlign: 'center', paddingTop: Spacing.sm }]}>
        {counts(inMonth) ? t('pbMonthSummary', { month: monthName(now), counts: counts(inMonth) }) : monthName(now)}
      </Text>
      {failed.length > 0 ? (
        <>
          <Group title={t('pbNeedsYou')}>
            {failed.map((r) => (
              <Row
                key={r.id}
                lead={<RowEmoji name="image" />}
                title={r.remotePath.split('/').pop() ?? r.remotePath}
                subtitle={r.error ? transferErrorMessage(r.error, r.direction) : undefined}
                subtitleColor={c.stop}
                trailing={<Button size="s" kind="neutral" label={t('retryButton')} onPress={() => void retry([r])} />}
              />
            ))}
          </Group>
          {failed.length > 1 ? (
            <Block>
              <Button size="lg" label={t('pbRetryAll', { count: failed.length })} onPress={() => void retry(failed)} />
            </Block>
          ) : null}
        </>
      ) : null}
      {recent.length > 0 ? (
        <Group title={t('pbRecent')}>
          {recent.map(([key, d]) => (
            <Row key={key} lead={<RowEmoji name="inbox" />} title={dayTitle(key, d.at)} subtitle={t('pbDaySummary', { counts: counts(d), time: clockTime(d.at) })} />
          ))}
        </Group>
      ) : (
        <Note text={t('noPhotosBackedUp')} />
      )}
    </BackupPage>
  );
}
