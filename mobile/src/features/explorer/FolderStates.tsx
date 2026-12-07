import { View } from 'react-native';

import { Button, Emoji, StatePage, Text, type EmojiName } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';

/** Widths (percent) of the name bars in the loading skeleton, varied so the rows do not look stamped. */
const SKELETON_NAME_WIDTHS = [70, 52, 84, 60, 66, 48, 76, 56];

/** Number of skeleton rows shown while a folder is read. */
const SKELETON_ROWS = 6;

/**
 * Mockup `.skel` rows shown while a folder is read: per row a 32x40 lead block, a name bar and a shorter meta bar, in the
 * translucent ink fill with 3 dp corners. Same 64 dp rhythm as a real row.
 */
export function FolderSkeleton() {
  const c = useScheme();
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={t('loadingFiles')} style={{ paddingTop: Spacing.xs }}>
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <View key={i} style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md }}>
          <View style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 32, height: 40, borderRadius: 3, backgroundColor: c.fill2 }} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ height: 12, width: `${SKELETON_NAME_WIDTHS[i % SKELETON_NAME_WIDTHS.length]}%`, borderRadius: 3, backgroundColor: c.fill2 }} />
            <View style={{ height: 10, width: '30%', marginTop: 10, borderRadius: 3, backgroundColor: c.fill2 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** One quiet line for the folder: previews are off because this device has no permission to download from that computer. */
export function PreviewsOffNote() {
  return (
    <View style={{ paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm }}>
      <Text style={LumenType.meta} muted>
        {t('previewsNeedPermission')}
      </Text>
    </View>
  );
}

/** A button under a status block. */
export type StatusAction = { label: string; onPress: () => void; icon?: (color: string) => React.ReactNode; busy?: boolean };

/**
 * A ring state page (empty folder, no filter matches, a folder that failed to open): the emoji in the ring, a title,
 * one line, then the pills.
 */
export function StatusBlock({ emoji, off = false, title, hint, actions = [] }: { emoji?: EmojiName; off?: boolean; title: string; hint?: string; actions?: StatusAction[] }) {
  return (
    <StatePage icon={emoji ? <Emoji name={emoji} size={40} off={off} /> : undefined} title={title} line={hint}>
      {actions.length > 0 ? <StatusButtons actions={actions} /> : null}
    </StatePage>
  );
}

/** The buttons under a state: the first is the primary pill, the rest are quiet. */
export function StatusButtons({ actions }: { actions: StatusAction[] }) {
  return (
    <>
      {actions.map((a, i) => (
        <Button key={a.label} size="lg" kind={i === 0 ? 'filled' : 'text'} label={a.label} onPress={a.onPress} renderIcon={a.icon} busy={a.busy} />
      ))}
    </>
  );
}
