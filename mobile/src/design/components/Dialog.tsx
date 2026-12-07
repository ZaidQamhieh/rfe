import { Modal, Pressable as RNPressable, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LumenType } from '../lumen';
import { insetPadding } from '../safeInsets';
import { useScheme } from '../theme';
import { Radii, SCRIM, Spacing } from '../tokens';
import { Button } from './Button';
import { Disclosure } from './Disclosure';
import { Text } from './Text';
import { useReducedMotion } from './useReducedMotion';

/**
 * Confirm dialog, Ring shape: centred title and line, then stacked 44 pills (the action, then Cancel).
 * `details` (with its `detailsLabel`) sits in a collapsed disclosure for technical text that is not part of the main message.
 */
export function ConfirmDialog({
  visible,
  title,
  description,
  details,
  detailsLabel,
  confirmLabel,
  cancelLabel,
  destructive,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  description: string;
  details?: string;
  detailsLabel?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  return (
    <Modal visible={visible} transparent animationType={still ? 'none' : 'fade'} onRequestClose={onCancel} statusBarTranslucent>
      <RNPressable style={{ flex: 1, backgroundColor: SCRIM, justifyContent: 'center', ...insetPadding(insets, Spacing.lg) }} onPress={onCancel} accessibilityLabel={cancelLabel}>
        <RNPressable accessibilityViewIsModal style={{ backgroundColor: c.surface, borderRadius: Radii.lg, padding: Spacing.lg, gap: Spacing.md2 }}>
          <Text style={[LumenType.title, { textAlign: 'center' }]} accessibilityRole="header">{title}</Text>
          <Text muted style={[LumenType.meta, { textAlign: 'center' }]}>{description}</Text>
          {details !== undefined && detailsLabel !== undefined ? (
            <Disclosure label={detailsLabel}>
              <Text muted style={{ lineHeight: 20 }}>{details}</Text>
            </Disclosure>
          ) : null}
          <View style={{ gap: Spacing.sm, marginTop: Spacing.sm }}>
            <Button size="dialog" kind={destructive ? 'neutral' : 'filled'} destructive={destructive} label={confirmLabel} onPress={onConfirm} />
            <Button size="dialog" kind="outlined" label={cancelLabel} onPress={onCancel} />
          </View>
        </RNPressable>
      </RNPressable>
    </Modal>
  );
}
