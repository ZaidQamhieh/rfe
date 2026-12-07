import { Search } from 'lucide-react-native';
import { TextInput, View } from 'react-native';

import { useScheme } from '../theme';
import { FontFamily, Radii, Spacing } from '../tokens';

/** Ring search field: a filled pill, 52 high, 15 text. */
export function SearchBar({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  const c = useScheme();
  return (
    <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: 20, paddingVertical: Spacing.sm, backgroundColor: c.surfaceContainerHigh, borderRadius: Radii.stadium }}>
      <Search size={16} color={c.onSurfaceVariant} />
      <TextInput
        accessibilityLabel={placeholder}
        autoFocus={autoFocus}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={c.onSurfaceVariant}
        style={{ flex: 1, padding: 0, fontSize: 15, fontFamily: FontFamily.regular, color: c.onSurface }}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
    </View>
  );
}
