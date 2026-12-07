import { Pause, Play } from 'lucide-react-native';
import { View } from 'react-native';

import { transfers, type TransferRecord } from '../../core/native';
import { Button, DuoIcon, Ring, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { etaSeconds, formatEta, formatSpeed } from './speedTracker';
import { movingTotals, pauseAllTarget } from './transferSections';

/**
 * The moving transfers at a glance: a ring with the share done and the speed, how many of the unfinished files are
 * moving, the time left, and one button that pauses or resumes them all.
 */
export function TransfersHero({ moving, unfinished, speeds }: { moving: TransferRecord[]; unfinished: number; speeds: Record<string, number> }) {
  const c = useScheme();
  const pauseAll = pauseAllTarget(moving);
  const { done, total } = movingTotals(moving);
  const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
  const speed = moving.reduce((sum, r) => sum + (speeds[r.id] ?? 0), 0);
  const eta = !pauseAll.resume && speed > 0 ? etaSeconds(total, done, speed) : null;
  const running = moving.filter((r) => r.state === 'RUNNING').length;
  const title = pauseAll.resume ? t('trPaused') : running === 0 ? t('trWaitingToStart') : t('trMovingCount', { count: running, total: unfinished });
  const figure = total > 0 ? t('trPercent', { percent }) : '';
  return (
    <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, alignItems: 'center' }}>
      <Ring percent={percent} paused={pauseAll.resume} label={[title, figure].filter(Boolean).join(', ')}>
        <Text style={LumenType.ringFigure}>{figure}</Text>
        {speed > 0 ? (
          <Text muted style={LumenType.note}>
            {formatSpeed(speed)}
          </Text>
        ) : null}
      </Ring>
      <Text accessibilityRole="header" style={[LumenType.rowTitle, { marginTop: Spacing.sm }]}>
        {title}
      </Text>
      {eta !== null ? (
        <Text style={LumenType.meta} color={c.onSurfaceVariant}>
          {t('trAboutLeft', { eta: formatEta(eta) })}
        </Text>
      ) : null}
      {pauseAll.ids.length > 0 ? (
        <Button
          style={{ alignSelf: 'stretch', marginTop: Spacing.md2 }}
          label={pauseAll.resume ? t('trResumeAll') : t('trPauseAll')}
          renderIcon={(color) => <DuoIcon icon={pauseAll.resume ? Play : Pause} size={20} color={color} />}
          onPress={() => void Promise.all(pauseAll.ids.map((id) => (pauseAll.resume ? transfers.resume(id) : transfers.pause(id))))}
        />
      ) : null}
    </View>
  );
}
