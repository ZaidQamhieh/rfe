import { ChevronDown, ChevronRight, ChevronUp, LayoutGrid, SlidersHorizontal } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';

import { Button, DuoIcon, Emoji, Group, MockupSwitch, Pressable, RadioMark, Text, type EmojiName } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { CATEGORY_LABEL, defaultFilters, SEARCH_CATEGORIES, type SearchCategory, type SearchFilters, type SearchMode } from './searchLogic';

const KIND_EMOJI: Record<SearchCategory, EmojiName> = { folder: 'file_folder', image: 'framed_picture', video: 'film_frames', audio: 'audio_bars', document: 'page_facing_up', archive: 'card_file_box', other: 'memo' };
const MODES: { key: SearchMode; label: 'searchModeSubstring' | 'searchModeGlob' | 'searchModeRegex' }[] = [
  { key: 'substring', label: 'searchModeSubstring' },
  { key: 'glob', label: 'searchModeGlob' },
  { key: 'regex', label: 'searchModeRegex' },
];

type Props = {
  filters: SearchFilters;
  /** The line shown when closed: where the search looks and which kinds. */
  summary: string;
  open: boolean;
  onToggle: () => void;
  onChange: (filters: SearchFilters) => void;
  /** The folder the search can be narrowed to; null at a computer's top level. */
  folder: string | null;
  canSearchContent: boolean;
  /** The search starts in the folder, or on the whole computer: what Reset goes back to. */
  defaultFromHere: boolean;
  resultCount: number | null;
  /** Rows after the switches (the computer being searched, all computers). */
  extra?: React.ReactNode;
};

/**
 * The lower half of the search header: a summary line that unfolds the kind tiles and an "Advanced search" line, which
 * unfolds in place to where to look and how to match. Every change applies at once; the filled button only closes the fold.
 */
export function SearchFold({ filters, summary, open, onToggle, onChange, folder, canSearchContent, defaultFromHere, resultCount, extra }: Props) {
  const c = useScheme();
  const { height } = useWindowDimensions();
  const [advanced, setAdvanced] = useState(false);
  const set = (p: Partial<SearchFilters>) => onChange({ ...filters, ...p });
  const toggleKind = (k: SearchCategory) => set({ categories: filters.categories.includes(k) ? filters.categories.filter((x) => x !== k) : [...filters.categories, k] });
  const Chevron = open ? ChevronUp : ChevronDown;
  const AdvancedChevron = advanced ? ChevronUp : ChevronDown;

  return (
    <View>
      <Pressable onPress={onToggle} accessibilityRole="button" accessibilityLabel={`${t('searchFiltersTooltip')}: ${summary}`} accessibilityState={{ expanded: open }} pressedScale={1}>
        <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.md2, paddingHorizontal: Spacing.md }}>
          <DuoIcon icon={SlidersHorizontal} size={18} />
          <Text numberOfLines={1} style={[LumenType.note, { flex: 1 }]}>{summary}</Text>
          <Chevron size={18} color={c.onSurface} />
        </View>
      </Pressable>
      {open ? (
        <ScrollView style={{ maxHeight: height * 0.6 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: Spacing.sm }}>
            <Tile label={t('filterAllChip')} selected={filters.categories.length === 0} onPress={() => set({ categories: [] })} thing={<LayoutGrid size={20} color={c.onSurface} />} />
            {SEARCH_CATEGORIES.map((k) => (
              <Tile key={k} label={t(CATEGORY_LABEL[k])} selected={filters.categories.includes(k)} onPress={() => toggleKind(k)} thing={<Emoji name={KIND_EMOJI[k]} size={20} />} />
            ))}
          </View>
          <Pressable onPress={() => setAdvanced((v) => !v)} accessibilityRole="button" accessibilityLabel={t('advancedSearch')} accessibilityState={{ expanded: advanced }} pressedScale={1}>
            <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.md }}>
              <Text style={LumenType.name}>{t('advancedSearch')}</Text>
              <AdvancedChevron size={18} color={c.onSurface} />
            </View>
          </Pressable>
          {advanced ? (
            <View style={{ paddingBottom: Spacing.sm, backgroundColor: c.surface }}>
              <Group title={t('searchScope')}>
                {folder !== null ? <Toggle title={t('searchInFolderOnly', { folder })} value={filters.fromHere} onToggle={() => set({ fromHere: !filters.fromHere })} /> : null}
                {canSearchContent ? <Toggle title={t('searchInsideFiles')} value={filters.content} onToggle={() => set({ content: !filters.content })} /> : null}
                <Toggle title={t('hiddenItemsLabel')} value={filters.includeHidden} onToggle={() => set({ includeHidden: !filters.includeHidden })} />
                {extra}
              </Group>
              <Group title={t('searchModeLabel')}>
                {MODES.map((m) => (
                  <Pressable key={m.key} onPress={() => set({ mode: m.key })} accessibilityRole="radio" accessibilityLabel={t(m.label)} accessibilityState={{ selected: filters.mode === m.key }} pressedScale={1}>
                    <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.md }}>
                      <Text style={[LumenType.name, { flex: 1 }]}>{t(m.label)}</Text>
                      <RadioMark selected={filters.mode === m.key} />
                    </View>
                  </Pressable>
                ))}
              </Group>
            </View>
          ) : null}
          <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, paddingBottom: Spacing.md, gap: Spacing.xs }}>
            <Button label={resultCount === null ? t('doneButton') : t('showNResults', { count: resultCount })} onPress={onToggle} />
            <Button kind="text" label={t('resetButton')} onPress={() => onChange(defaultFilters(defaultFromHere))} />
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

function Tile({ label, selected, onPress, thing }: { label: string; selected: boolean; onPress: () => void; thing: React.ReactNode }) {
  const c = useScheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} style={{ width: '25%' }}>
      <View style={{ minHeight: 48, marginHorizontal: Spacing.xs, marginVertical: Spacing.xs, paddingVertical: Spacing.xs, alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, borderRadius: Radii.menu, borderWidth: 1, borderColor: selected ? c.onSurface : 'transparent' }}>
        {thing}
        <Text numberOfLines={1} style={LumenType.note}>{label}</Text>
      </View>
    </Pressable>
  );
}

function Toggle({ title, value, onToggle }: { title: string; value: boolean; onToggle: () => void }) {
  return (
    <Pressable onPress={onToggle} accessibilityLabel={title} accessibilityRole="switch" accessibilityState={{ checked: value }} pressedScale={1}>
      <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.md }}>
        <Text numberOfLines={2} style={[LumenType.name, { flex: 1 }]}>{title}</Text>
        <MockupSwitch value={value} />
      </View>
    </Pressable>
  );
}

/** A row of the "Search in" card that goes somewhere. */
export function FoldLink({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useScheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} pressedScale={1}>
      <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.md }}>
        <Text numberOfLines={1} style={[LumenType.name, { flex: 1 }]}>{label}</Text>
        <ChevronRight size={18} color={c.onSurfaceVariant} />
      </View>
    </Pressable>
  );
}
