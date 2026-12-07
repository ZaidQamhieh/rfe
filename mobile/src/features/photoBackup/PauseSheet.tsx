import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { BottomSheet, Row, SheetHead } from '../../design/components';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { RowEmoji } from './parts';
import { pauseFor, type PauseChoice } from './photoBackupLogic';
import { onWifi } from './photoBackupService';
import { clockTime } from './when';

/** How long to hold the backup back. */
export function PauseSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (choice: PauseChoice) => void }) {
  const hour = pauseFor('hour', new Date());
  // "Until Wi-Fi" would end at once on Wi-Fi, so it is offered only off it.
  const [wifi, setWifi] = useState(true);
  useEffect(() => {
    if (visible) void onWifi().then(setWifi, () => setWifi(true));
  }, [visible]);
  const rows: { choice: PauseChoice; title: string; subtitle: string }[] = [
    { choice: 'hour', title: t('pbPauseHour'), subtitle: typeof hour === 'object' ? t('pbResumesAt', { time: clockTime(hour.until) }) : '' },
    ...(wifi ? [] : [{ choice: 'wifi' as const, title: t('pbPauseWifi'), subtitle: t('pbResumesOnWifi') }]),
    { choice: 'tomorrow', title: t('pbPauseTomorrow'), subtitle: t('pbResumesMorning') },
    { choice: 'manual', title: t('pbPauseManual'), subtitle: t('pbUntilYouStart') },
  ];
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHead title={t('pbPauseTitle')} subtitle={t('pbPauseSubtitle')} />
      <View style={{ paddingBottom: Spacing.md }}>
        {rows.map((r) => (
          <Row key={r.choice} lead={<RowEmoji name="inbox" />} title={r.title} subtitle={r.subtitle} onPress={() => onPick(r.choice)} />
        ))}
      </View>
    </BottomSheet>
  );
}
