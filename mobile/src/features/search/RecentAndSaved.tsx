import { X } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';

import { Button, Emoji, Group, Pressable, Row, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { useCollections } from '../../state/collections';

/** Empty-query body: saved searches, then recent ones (each removable), or a short hint when there are none. */
export function RecentAndSaved({ onPick, hint }: { onPick: (q: string) => void; hint: string }) {
  const c = useScheme();
  const saved = useCollections((s) => s.savedSearches);
  const recent = useCollections((s) => s.recentSearches);
  const removeSaved = useCollections((s) => s.removeSavedSearch);
  const removeRecent = useCollections((s) => s.removeRecentSearch);
  const clearRecent = useCollections((s) => s.clearRecentSearches);
  const remove = (label: string, onRemove: () => void) => (
    <Pressable onPress={onRemove} accessibilityLabel={t('removeLabel', { label })} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
      <X size={20} color={c.onSurfaceVariant} />
    </Pressable>
  );
  if (saved.length === 0 && recent.length === 0) {
    return (
      <View style={{ paddingTop: Spacing.lg, paddingHorizontal: Spacing.lg }}>
        <Text style={[LumenType.name, { lineHeight: 24 }]} muted>{hint}</Text>
      </View>
    );
  }
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: Spacing.lg }}>
      {saved.length > 0 && (
        <Group title={t('savedSearches')}>
          {saved.map((s) => (
            <Row key={s.name} lead={<Emoji name="pushpin" size={28} />} title={s.name} subtitle={s.query} onPress={() => onPick(s.query)} trailing={remove(s.name, () => void removeSaved(s.name))} />
          ))}
        </Group>
      )}
      {recent.length > 0 && (
        <Group title={t('recentSearches')} trailing={<Button size="s" kind="text" label={t('clearAllButton')} onPress={() => void clearRecent()} />}>
          {recent.map((q) => (
            <Row key={q} lead={<Emoji name="stopwatch" size={28} />} title={q} onPress={() => onPick(q)} trailing={remove(q, () => void removeRecent(q))} />
          ))}
        </Group>
      )}
    </ScrollView>
  );
}
