import { type ReactNode } from 'react';
import { View } from 'react-native';

import { LumenType } from '../lumen';
import { Spacing } from '../tokens';
import { Ring, type RingTone } from './Ring';
import { Text } from './Text';

/** The head of a page that has cards under it: a ring with a thing inside, a heading and one line, starting under the top bar. */
export function RingHero({ icon, title, line, tone }: { icon: ReactNode; title: string; line?: string; tone?: RingTone }) {
  return (
    <View style={{ alignItems: 'center', paddingTop: Spacing.md, paddingHorizontal: Spacing.lg }}>
      <Ring tone={tone} percent={100} label={title}>
        {icon}
      </Ring>
      <Text accessibilityRole="header" style={[LumenType.appbar, { marginTop: Spacing.md, textAlign: 'center' }]}>{title}</Text>
      {line ? <Text muted style={[LumenType.note, { marginTop: Spacing.xs, textAlign: 'center' }]}>{line}</Text> : null}
    </View>
  );
}
