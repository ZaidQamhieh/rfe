import { View } from 'react-native';

import { LumenSize, LumenType } from '../lumen';
import { useScheme } from '../theme';
import { Spacing } from '../tokens';
import { GroupedCard } from './Card';
import { Pressable } from './Pressable';
import { Text } from './Text';

/** The 24 radio mark: a 7 inset ring of ink when selected, a 2 ring of ink-3 when not. Display only. */
export function RadioMark({ selected }: { selected: boolean }) {
  const c = useScheme();
  return <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: selected ? 7 : 2, borderColor: selected ? c.onSurface : c.outline }} />;
}

export type RadioOption = { label: string; note?: string };

/** Ring's choice of one: a card with one row per choice, each saying what picking it does, with a rule between rows. */
export function RadioCard({ options, selectedIndex, onChange, disabled = false }: { options: RadioOption[]; selectedIndex: number; onChange: (i: number) => void; disabled?: boolean }) {
  const c = useScheme();
  return (
    <View accessibilityRole="radiogroup">
      <GroupedCard padded={false}>
        {options.map((o, i) => (
          <Pressable
            key={o.label}
            onPress={() => onChange(i)}
            disabled={disabled}
            pressedScale={1}
            accessibilityRole="radio"
            accessibilityLabel={o.note ? `${o.label}, ${o.note}` : o.label}
            accessibilityState={{ checked: i === selectedIndex, disabled }}
          >
            <View style={{ minHeight: LumenSize.rowMinHeight, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderTopWidth: i ? 1 : 0, borderTopColor: c.rule, opacity: disabled ? 0.4 : 1 }}>
              <View style={{ flex: 1 }}>
                <Text style={LumenType.rowTitle}>{o.label}</Text>
                {o.note ? <Text muted style={LumenType.note}>{o.note}</Text> : null}
              </View>
              <RadioMark selected={i === selectedIndex} />
            </View>
          </Pressable>
        ))}
      </GroupedCard>
    </View>
  );
}
