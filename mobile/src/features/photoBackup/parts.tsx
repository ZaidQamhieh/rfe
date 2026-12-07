import { ChevronRight } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Image, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Emoji, MockupSwitch, Pressable, Row, Text, type EmojiName } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';

const LEAD = 40;
const EMOJI = 28;
const THUMB_RADIUS = 12;

/** A photo backup page: one scrolling column with room for the gesture bar. */
export function BackupPage({ children }: { children: ReactNode }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface }} contentContainerStyle={{ paddingBottom: insets.bottom + Spacing.xl }}>
      {children}
    </ScrollView>
  );
}

export const RowEmoji = ({ name }: { name: EmojiName }) => (
  <View style={{ width: LEAD, height: LEAD, alignItems: 'center', justifyContent: 'center' }}>
    <Emoji name={name} size={EMOJI} />
  </View>
);

/** A small local picture, or the picture emoji when there is none. */
export function Thumb({ uri }: { uri: string | null }) {
  if (!uri) return <RowEmoji name="image" />;
  return <Image source={{ uri }} style={{ width: LEAD, height: LEAD, borderRadius: THUMB_RADIUS }} />;
}

export function SwitchRow({ title, subtitle, value, onChange, lead, disabled }: { title: string; subtitle?: string; value: boolean; onChange: (v: boolean) => void; lead?: ReactNode; disabled?: boolean }) {
  return (
    <Pressable onPress={disabled ? undefined : () => onChange(!value)} disabled={disabled} accessibilityRole="switch" accessibilityLabel={title} accessibilityState={{ checked: value, disabled }} style={{ opacity: disabled ? 0.5 : 1 }} pressedScale={1}>
      <Row title={title} subtitle={subtitle} lead={lead} trailing={<MockupSwitch value={value} />} />
    </Pressable>
  );
}

export function LinkRow({ emoji, title, subtitle, onPress }: { emoji: EmojiName; title: string; subtitle?: string; onPress: () => void }) {
  const c = useScheme();
  return <Row lead={<RowEmoji name={emoji} />} title={title} subtitle={subtitle} trailing={<ChevronRight size={20} color={c.outline} />} onPress={onPress} />;
}

/** The ring (or picture) above one heading and one line. */
export function Hero({ children, heading, line, alert }: { children?: ReactNode; heading: string; line?: string; alert?: boolean }) {
  return (
    <View style={{ alignItems: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.md, paddingTop: Spacing.xs }}>
      {children}
      <Text accessibilityRole="header" style={[LumenType.appbar, { marginTop: Spacing.sm, textAlign: 'center' }]}>{heading}</Text>
      {line ? <Text muted accessibilityRole={alert ? 'alert' : undefined} style={[LumenType.note, { textAlign: 'center' }]}>{line}</Text> : null}
    </View>
  );
}

/** The page's one primary button, under the hero. */
export const Primary = ({ children }: { children: ReactNode }) => <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md }}>{children}</View>;

export const Note = ({ text }: { text: string }) => (
  <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md2, textAlign: 'center' }]}>{text}</Text>
);

/** A block (a radio card or segmented choice) with the page's side margins. */
export const Block = ({ children }: { children: ReactNode }) => <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2, gap: Spacing.sm }}>{children}</View>;
