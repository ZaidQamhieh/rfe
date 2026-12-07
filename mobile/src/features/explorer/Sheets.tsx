import { ArrowDown, ArrowUp, Plus, Star } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';

import type { Host } from '../../core/models/host';
import { BottomSheet, Button, Emoji, Group, GroupedCard, MockupSwitch, Pressable, Row, Segmented, SectionLabel, SheetHead, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { useSettings } from '../../state/settings';
import { useCollections } from '../../state/collections';
import { folderLabel, sortFieldLabel } from './paths';
import type { EntryDensity, SortField, SortOrder } from '../../core/models/sort';

const SORT_FIELDS: SortField[] = ['name', 'size', 'date', 'type'];

export function ViewOptionsSheet({ visible, onClose, gridView, density, foldersFirst, sort, showHidden, hiddenCount, onToggleShowHidden }: { visible: boolean; onClose: () => void; gridView: boolean; density: EntryDensity; foldersFirst: boolean; sort: SortOrder; showHidden: boolean; hiddenCount: number; onToggleShowHidden: () => void }) {
  const c = useScheme();
  const setApp = useSettings((s) => s.setApp);
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHead title={t('viewOptionsTitle')} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: Spacing.md, paddingBottom: Spacing.lg, gap: Spacing.sm }}>
        <SectionLabel title={t('layoutLabel')} />
        <Segmented options={[t('listLabel'), t('gridLabel')]} selectedIndex={gridView ? 1 : 0} onChange={(i) => setApp('gridView', i === 1)} />
        <View style={{ height: Spacing.sm }} />
        <SectionLabel title={t('densityLabel')} />
        <Segmented options={[t('comfortableLabel'), t('compactLabel')]} selectedIndex={density === 'compact' ? 1 : 0} onChange={(i) => setApp('density', i === 1 ? 'compact' : 'comfortable')} />
        <View style={{ height: Spacing.sm }} />
        <SectionLabel title={t('sortByLabel')} />
        <GroupedCard padded={false}>
          {SORT_FIELDS.map((f, i) => (
            <Pressable
              key={f}
              onPress={() => setApp('sort', sort.field === f ? { ...sort, ascending: !sort.ascending } : { field: f, ascending: true })}
              accessibilityLabel={sortFieldLabel(f)}
              accessibilityState={{ selected: sort.field === f }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: Spacing.md, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: c.rule }}>
                <Text style={[LumenType.name, { flex: 1 }]} color={sort.field === f ? c.primary : c.onSurface}>{sortFieldLabel(f)}</Text>
                {sort.field === f && (sort.ascending ? <ArrowUp size={18} color={c.primary} /> : <ArrowDown size={18} color={c.primary} />)}
              </View>
            </Pressable>
          ))}
        </GroupedCard>
        <View style={{ height: Spacing.sm }} />
        <SectionLabel title={t('optionsLabel')} />
        <GroupedCard padded={false}>
          <ToggleRow title={t('foldersFirstLabel')} value={foldersFirst} onPress={() => void setApp('foldersFirst', !foldersFirst)} divider />
          <ToggleRow title={t('showHiddenItems')} subtitle={hiddenCount > 0 ? t('nHiddenByVisibility', { count: hiddenCount }) : undefined} value={showHidden} onPress={onToggleShowHidden} />
        </GroupedCard>
      </ScrollView>
    </BottomSheet>
  );
}

function ToggleRow({ title, subtitle, value, onPress, divider }: { title: string; subtitle?: string; value: boolean; onPress?: () => void; divider?: boolean }) {
  const c = useScheme();
  const row = (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md, borderBottomWidth: divider ? 1 : 0, borderBottomColor: c.rule }}>
      <View style={{ flex: 1 }}>
        <Text style={LumenType.name}>{title}</Text>
        {subtitle ? <Text muted style={[LumenType.meta, { marginTop: 1 }]}>{subtitle}</Text> : null}
      </View>
      <MockupSwitch value={value} />
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityLabel={title}>{row}</Pressable> : row;
}

export function FavoritesSheet({ visible, onClose, host, path, onOpen }: { visible: boolean; onClose: () => void; host: Host; path: string; onOpen: (path: string) => void }) {
  const c = useScheme();
  const favs = useCollections((s) => s.favorites).filter((f) => f.hostId === host.id);
  const toggle = useCollections((s) => s.toggleFavorite);
  const remove = useCollections((s) => s.removeFavorite);
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHead title={t('favoritesTitle')} />
      {favs.length === 0 ? (
        <Text muted style={[LumenType.meta, { textAlign: 'center', paddingHorizontal: Spacing.md3, paddingBottom: Spacing.sm }]}>{t('noFavoritesYet')}</Text>
      ) : (
        <ScrollView>
          <Group>
            {favs.map((f) => (
              <Row
                key={f.path}
                lead={<Emoji name="file_folder" size={40} />}
                title={f.label}
                subtitle={f.path}
                onPress={() => { onClose(); onOpen(f.path); }}
                accessibilityLabel={f.label}
                trailing={
                  <Pressable onPress={() => remove(f.hostId, f.path)} pressedScale={0.92} accessibilityLabel={t('removeFavoriteTooltip')} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                    <Star size={20} color={c.onSurfaceVariant} fill={c.onSurfaceVariant} />
                  </Pressable>
                }
              />
            ))}
          </Group>
        </ScrollView>
      )}
      <View style={{ padding: Spacing.md }}>
        <Button size="lg" label={t('addCurrentFolderLabel', { name: folderLabel(path) })} onPress={() => void toggle({ hostId: host.id, path, label: folderLabel(path) })} renderIcon={(k) => <Plus size={20} color={k} />} />
      </View>
    </BottomSheet>
  );
}
