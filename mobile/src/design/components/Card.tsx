import type { ReactNode } from 'react';
import { Children, Fragment } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

import { useScheme } from '../theme';
import { LumenSize, LumenType } from '../lumen';
import { Text } from './Text';
import { Spacing } from '../tokens';

/** Ring card: the sheet colour, a 1px rule outline drawn as a shadow (so it takes no space), 28 radius, clips its rows. */
export function GroupedCard({ children, padded = true, style }: { children: ReactNode; padded?: boolean; style?: StyleProp<ViewStyle> }) {
  const c = useScheme();
  return (
    <View
      style={[
        { backgroundColor: c.surfaceContainerLowest, boxShadow: `0 0 0 1px ${c.rule}`, borderRadius: LumenSize.cardRadius, padding: padded ? LumenSize.cardPadding : 0, overflow: 'hidden' },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** Group label above a card: 13/16 500 ink-3, sentence case, optional trailing action. */
export function SectionLabel({ title, trailing }: { title: string; trailing?: ReactNode }) {
  const c = useScheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, paddingBottom: Spacing.xs }}>
      <Text color={c.outline} accessibilityRole="header" style={[LumenType.groupLabel, { flex: 1 }]}>
        {title}
      </Text>
      {trailing}
    </View>
  );
}

/**
 * A labelled group of rows in one card: the label sits 32 from the screen edge (card margin 16 plus 16), 20 above it
 * and 8 below; rows are divided by a 1px rule. Without a title the card keeps 12 above it.
 */
export function Group({ title, trailing, children }: { title?: string; trailing?: ReactNode; children: ReactNode }) {
  const c = useScheme();
  const rows = Children.toArray(children);
  return (
    <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
      {title ? (
        <SectionLabel title={title} trailing={trailing} />
      ) : null}
      <GroupedCard padded={false}>
        {rows.map((row, i) => (
          <Fragment key={i}>
            {i > 0 ? <View style={{ height: 1, backgroundColor: c.rule }} /> : null}
            {row}
          </Fragment>
        ))}
      </GroupedCard>
    </View>
  );
}

/** One row of a long list drawn as one card: rounded at the first and last row, a rule between rows. The list stays virtualised. */
export function CardRow({ index, count, children }: { index: number; count: number; children: ReactNode }) {
  const c = useScheme();
  const top = index === 0 ? LumenSize.cardRadius : 0;
  const bottom = index === count - 1 ? LumenSize.cardRadius : 0;
  return (
    <View style={{ marginHorizontal: Spacing.md, overflow: 'hidden', backgroundColor: c.surfaceContainerLowest, borderTopLeftRadius: top, borderTopRightRadius: top, borderBottomLeftRadius: bottom, borderBottomRightRadius: bottom, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.rule }}>
      {children}
    </View>
  );
}
