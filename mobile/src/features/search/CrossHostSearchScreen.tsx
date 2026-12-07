import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';

import type { Host } from '../../core/models/host';
import { useDebouncedCall } from '../../core/useDebouncedCall';
import { Emoji, Group, StatePage, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { useActiveHost } from '../../state/activeHost';
import { useCollections } from '../../state/collections';
import { openSearchResult } from '../explorer/reveal';
import { createCrossHostSearch, groupByHost, MIN_CROSS_QUERY } from './crossHostSearch';
import { RecentAndSaved } from './RecentAndSaved';
import { ResultRow, ResultSkeleton, ScopeChips, SearchBarRow, type ScopeChipSpec } from './SearchParts';
import { Spacing } from '../../design/tokens';

const DEBOUNCE_MS = 400;

/** Searches every paired computer at once; hits stream in per computer under its name and unreachable computers are listed at the bottom. */
export function CrossHostSearchScreen({ hosts, initialQuery = '' }: { hosts: Host[]; initialQuery?: string }) {
  const c = useScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const active = useActiveHost((s) => s.active);
  const search = useMemo(() => createCrossHostSearch({ hosts, getClient: (h) => clientForHost(h) }), [hosts]);
  const state = useStore(search);
  const [text, setText] = useState(initialQuery);
  const debounce = useDebouncedCall(DEBOUNCE_MS);
  const recordSearch = useCollections((s) => s.recordSearch);
  const runNow = (v: string) => {
    if (v.trim().length >= MIN_CROSS_QUERY) void recordSearch(v.trim());
    void search.run(v);
  };
  const onChange = (v: string) => {
    setText(v);
    debounce.schedule(() => runNow(v));
  };

  // Words carried over from one computer's search run at once.
  useEffect(() => {
    if (initialQuery) runNow(initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per search store, not on every keystroke
  }, [search]);

  const query = text.trim();
  const groups = groupByHost(state.results);
  const failedHosts = hosts.filter((h) => state.failed.includes(h.id));
  const short = query.length < MIN_CROSS_QUERY;
  const current = active ? hosts.find((h) => h.id === active.host.id) : undefined;

  const chips: ScopeChipSpec<'this'>[] = [
    ...(current ? [{ key: 'this', label: t('searchScopeThisComputer'), action: 'this' as const }] : []),
    { key: 'all', label: t('searchScopeAllComputers'), selected: true },
  ];

  let body: React.ReactNode;
  if (query === '') body = <RecentAndSaved onPick={onChange} hint={t('searchShortQuery', { count: MIN_CROSS_QUERY })} />;
  else if (short) {
    body = (
      <View style={{ paddingTop: Spacing.lg, paddingHorizontal: Spacing.lg }}>
        <Text style={[LumenType.name, { lineHeight: 24 }]} muted>{t('searchShortQuery', { count: MIN_CROSS_QUERY })}</Text>
      </View>
    );
  } else if (state.searching && state.results.length === 0) body = <ResultSkeleton />;
  else if (state.results.length === 0) {
    body = (
      <StatePage
        icon={<Emoji name="card_file_box" size={40} />}
        title={t('searchNothingEverywhere', { query })}
        line={failedHosts.length > 0 ? t('crossHostUnreachableCount', { count: failedHosts.length }) : t('searchNothingEverywhereHint')}
      />
    );
  } else {
    body = (
      <ScrollView contentContainerStyle={{ paddingBottom: Spacing.lg }} keyboardShouldPersistTaps="handled">
        {groups.map((g) => (
          <Group key={g.host.id} title={t('crossHostFound', { host: g.host.label, count: g.entries.length })}>
            {g.entries.map((entry) => (
              <ResultRow key={entry.path} entry={entry} query={query} highlight onPress={() => openSearchResult(router, g.host, entry)} label={t('searchResultOnHost', { name: entry.name, host: g.host.label })} />
            ))}
          </Group>
        ))}
        {failedHosts.map((h) => (
          <Text key={h.id} style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md2, textAlign: 'center' }]} muted>
            {t('crossHostOffline', { host: h.label })}
          </Text>
        ))}
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.surface, paddingTop: insets.top }}>
      <SearchBarRow value={text} onChange={onChange} placeholder={t('crossHostSearchHint')} onClear={() => onChange('')} />
      <ScopeChips chips={chips} onAction={() => current && router.replace({ pathname: '/host/[id]/search', params: { id: current.id, path: '' } })} />
      <View style={{ flex: 1 }}>{body}</View>
    </View>
  );
}
