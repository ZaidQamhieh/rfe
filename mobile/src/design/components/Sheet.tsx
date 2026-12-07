import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Modal, Pressable as RNPressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LumenType } from '../lumen';
import { useScheme } from '../theme';
import { Radii, Spacing } from '../tokens';
import { Pressable } from './Pressable';
import { Text } from './Text';
import { useReducedMotion } from './useReducedMotion';
import { t } from '../../i18n';

/**
 * Modal bottom sheet (32 top radius on the sheet colour, scrim, 24 bottom padding plus safe area); tap scrim or back to
 * dismiss. The "Close" target is only the scrim above the sheet, so a tap at its centre is never covered by the sheet.
 */
export function BottomSheet({ visible, onClose, children, maxHeight = '85%' }: { visible: boolean; onClose: () => void; children: ReactNode; maxHeight?: number | `${number}%` }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  return (
    <Modal visible={visible} transparent animationType={still ? 'none' : 'slide'} onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: c.scrim }}>
        <RNPressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel={t('closeLabel')} />
        <View accessibilityViewIsModal style={{ backgroundColor: c.surfaceContainerLowest, borderTopLeftRadius: Radii.sheet, borderTopRightRadius: Radii.sheet, maxHeight, paddingBottom: insets.bottom + Spacing.lg, overflow: 'hidden' }}>
          {children}
        </View>
      </View>
    </Modal>
  );
}

export function SheetGrabber() {
  const c = useScheme();
  return <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: c.rule2, alignSelf: 'center' }} />;
}

/** Title block with grabber (SheetHead). */
export function SheetHead({ title, subtitle, titleLines }: { title: string; subtitle?: string; titleLines?: number }) {
  return (
    <View>
      <View style={{ paddingTop: Spacing.md2, paddingBottom: Spacing.xs }}>
        <SheetGrabber />
      </View>
      <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2, paddingBottom: Spacing.sm }}>
        <Text numberOfLines={titleLines} style={[LumenType.title, { textAlign: 'center' }]} accessibilityRole="header">{title}</Text>
        {subtitle ? <Text muted style={[LumenType.meta, { marginTop: Spacing.xs, textAlign: 'center' }]}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}

/** Centred sheet or dialog heading with an optional close button (SheetHero). */
export function SheetHero({ title, subtitle, onClose, showGrabber = true }: { title: string; subtitle?: string; onClose?: () => void; showGrabber?: boolean }) {
  const c = useScheme();
  return (
    <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2, paddingBottom: Spacing.sm }}>
      {showGrabber && <SheetGrabber />}
      {/* The side padding matches the close button, so the title stays centred with or without it. */}
      <View style={{ paddingHorizontal: onClose ? 48 : 0, paddingTop: Spacing.md2, minHeight: 48 }}>
        <Text numberOfLines={2} accessibilityRole="header" style={[LumenType.title, { textAlign: 'center' }]}>{title}</Text>
        {subtitle ? <Text muted style={[LumenType.meta, { marginTop: Spacing.xs, textAlign: 'center' }]}>{subtitle}</Text> : null}
        {onClose && (
          <Pressable onPress={onClose} accessibilityLabel={t('closeLabel')} style={{ position: 'absolute', right: -Spacing.sm, top: Spacing.sm, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
            <X size={20} color={c.onSurface} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

export function ActionListTile({ icon, label, onPress, tint, trailing, disabled = false }: { icon: ReactNode; label: string; onPress: () => void; tint?: string; trailing?: ReactNode; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityLabel={label} accessibilityState={{ disabled }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.md, minHeight: 64, opacity: disabled ? 0.4 : 1 }}>
        {icon}
        <Text color={tint} style={[LumenType.name, { flex: 1 }]} numberOfLines={2}>{label}</Text>
        {trailing}
      </View>
    </Pressable>
  );
}

/** Rounded card of action rows with inset dividers (ActionListCard). */
export function ActionListCard({ children }: { children: ReactNode[] }) {
  const c = useScheme();
  return (
    <View style={{ backgroundColor: c.surfaceContainerLowest, borderRadius: Radii.card, boxShadow: `0 0 0 1px ${c.rule}`, overflow: 'hidden', margin: 1 }}>
      {children.map((ch, i) => (
        <View key={i}>
          {i > 0 && <View style={{ height: 1, backgroundColor: c.rule }} />}
          {ch}
        </View>
      ))}
    </View>
  );
}

export function SheetScroll({ children }: { children: ReactNode }) {
  return <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}
