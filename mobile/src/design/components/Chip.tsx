import type { ReactNode } from 'react';
import { View } from 'react-native';

import { LumenType } from '../lumen';
import { useScheme } from '../theme';
import { Radii, Spacing } from '../tokens';
import { Pressable } from './Pressable';
import { Text } from './Text';

/** Ring filter chip: a 36 pill, 14/500 label in a 1px rule-2 outline; selected = filled. */
export function Chip({ label, selected = false, onPress, icon, disabled = false }: { label: string; selected?: boolean; onPress?: () => void; icon?: ReactNode; disabled?: boolean }) {
  const c = useScheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }} style={{ borderRadius: Radii.chip, opacity: disabled ? 0.4 : 1 }}>
      <View
        style={{
          height: 36,
          paddingHorizontal: Spacing.md2,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          borderRadius: Radii.chip,
          borderWidth: 1,
          borderColor: selected ? 'transparent' : c.rule2,
          backgroundColor: selected ? c.surfaceContainer : 'transparent',
        }}
      >
        {icon}
        <Text style={LumenType.pill} color={c.onSurface} numberOfLines={1}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
