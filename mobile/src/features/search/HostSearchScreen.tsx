import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable as RNPressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';

import { CONTENT_SEARCH_API_VERSION } from '../../core/api/agentClient';
import type { Host } from '../../core/models/host';
import { useDebouncedCall } from '../../core/useDebouncedCall';
import { CardRow, ErrorRetry, Pressable, Text, useDialogs } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { t } from '../../i18n';
import { PAIR_ROUTE } from '../hosts/EmptyPairPrompt';
import { clientForHost } from '../../services';
import { useCollections } from '../../state/collections';
import { useResolvedVisibility } from '../../state/settings';
import { useActiveHost } from '../../state/activeHost';
import { openSearchResult } from '../explorer/reveal';
import { ComputerSwitcherSheet } from '../hosts/ComputerSwitcherSheet';
import { useHostStatus } from '../hosts/useHostStatus';
import { useWorkspaces } from '../hosts/useWorkspaces';
import { folderLabel } from '../explorer/paths';
import { humanizeError } from '../../core/humanizeError';
import { RecentAndSaved } from './RecentAndSaved';
import { FoldLink, SearchFold } from './SearchFold';
import { GlobIndicator, NoResults, ResultRow, ResultSkeleton, SearchBarRow, SectionHeading, TruncationBanner } from './SearchParts';
import { createSearchController } from './searchController';
import { defaultFilters, filterSearchResults, shouldRerunAfterReconnect, suggestQuery, type SearchFilters } from './searchLogic';
import { scopeLabels, scopePhrase } from './searchScope';
import { Radii, Spacing } from '../../design/tokens';

const DEBOUNCE_MS = 450;
/** Delay before a failed content-search capability check is retried once. */
const HEALTH_RETRY_MS = 3000;

/** Search one host: debounced query, a rounded header whose summary line unfolds the filters, recent and saved searches. Tapping a hit shows its folder in Files. */
export function HostSearchScreen({ host, currentPath, onlyEverywhere }: { host: Host; currentPath: string; onlyEverywhere?: boolean }) {
  const c = useScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dialogs = useDialogs();
  const vis = useResolvedVisibility(host.id);
  const recordSearch = useCollections((s) => s.recordSearch);
  const controller = useMemo(
    () => createSearchController({ getClient: () => clientForHost(host), humanize: humanizeError, onSearched: (q) => void recordSearch(q) }),
    [host, recordSearch],
  );
  const state = useStore(controller);
  const [text, setText] = useState('');
  const [filters, setFilters] = useState<SearchFilters>(() => defaultFilters(!onlyEverywhere));
  const [filterOpen, setFilterOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const debounce = useDebouncedCall(DEBOUNCE_MS);
  // Searching inside files is offered only when this computer says it can (an older one would silently search names).
  // A failed check is 'unknown' and retried once, so one dropped request does not hide the option for good.
  const [contentSupport, setContentSupport] = useState<'checking' | 'yes' | 'no' | 'unknown'>('checking');
  const canSearchContent = contentSupport === 'yes';
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = (attempt: number) => {
      clientForHost(host)
        .then((cl) => cl.health())
        .then((hl) => {
          if (live) setContentSupport(hl.apiVersion >= CONTENT_SEARCH_API_VERSION ? 'yes' : 'no');
        })
        .catch(() => {
          if (!live) return;
          setContentSupport('unknown');
          if (attempt === 0) retry = setTimeout(() => check(1), HEALTH_RETRY_MS);
        });
    };
    check(0);
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [host]);

  // A search that failed because the computer was away runs again by itself when the computer answers.
  const { online } = useHostStatus(host);
  const failed = !!state.error && !state.loading;
  const failedWhileAway = useRef(false);
  useEffect(() => {
    // Remember a failure that happened while the computer was away, so a computer that returns mid-search still reruns it.
    if (!online && (failed || state.loading)) failedWhileAway.current = true;
    if (online && !failed && !state.loading) failedWhileAway.current = false;
    // Only the computer coming back reruns the search; a failure while it is up (bad pattern, server error) must not loop.
    if (online && failedWhileAway.current && shouldRerunAfterReconnect({ online, failed, text })) {
      failedWhileAway.current = false;
      void controller.run(text, filters, currentPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, failed, state.loading]);

  const run = (value: string, f: SearchFilters = filters) => {
    debounce.cancel();
    void controller.run(value, f, currentPath);
  };
  const onChange = (value: string) => {
    setText(value);
    debounce.schedule(() => void controller.run(value, filters, currentPath));
  };
  const apply = (f: SearchFilters) => {
    setFilters(f);
    if (text.trim()) run(text, f);
  };
  const toggleFold = () => {
    Keyboard.dismiss();
    setFilterOpen((v) => !v);
  };
  const pick = (q: string) => {
    setText(q);
    run(q);
  };
  const allComputers = () => router.replace(text.trim() ? { pathname: '/search', params: { q: text.trim() } } : '/search');

  async function saveCurrent() {
    const q = text.trim();
    if (!q) return;
    const name = await dialogs.prompt({ title: t('saveSearch'), placeholder: t('savedSearchName'), initialValue: q, confirmLabel: t('saveButton') });
    if (name) await useCollections.getState().addSavedSearch({ name, query: q });
  }

  const results = useMemo(() => filterSearchResults(state.raw, vis, filters.includeHidden), [state.raw, vis, filters.includeHidden]);
  const glob = state.glob;
  const active = useActiveHost((s) => s.active);
  const rootPath = active?.host.id === host.id ? active.rootPath : undefined;
  const banner = state.truncated ? t('showingFirstNResults', { limit: results.length }) : state.timeBudgetHit ? t('searchTimedOut') : null;
  const labels = scopeLabels(filters, host.label, folderLabel(currentPath), currentPath);
  const scope = scopePhrase(filters.fromHere, labels);

  let body: React.ReactNode;
  if (state.query === '') body = <RecentAndSaved onPick={pick} hint={t('typeToSearch')} />;
  else if (state.loading) body = <ResultSkeleton />;
  else if (state.error) body = <ErrorRetry message={t('searchFailed', { error: state.error })} onRetry={() => run(text)} />;
  else if (results.length === 0) {
    const suggestion = suggestQuery(state.query);
    body = (
      <NoResults
        title={t('searchNothingCalled', { query: state.query, scope })}
        actions={[
          { label: t('searchAllComputersButton'), primary: true, onPress: allComputers },
          ...(suggestion ? [{ label: t('searchTrySpelling', { query: suggestion }), onPress: () => pick(suggestion) }] : []),
        ]}
      />
    );
  } else {
    body = (
      <FlatList
        data={results}
        keyExtractor={(e) => e.path}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 18 }}
        ListHeaderComponent={
          <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingRight: Spacing.xs }}>
            <SectionHeading text={t(filters.fromHere ? 'searchFoundIn' : 'searchFoundOn', { count: results.length, scope })} />
            <Pressable onPress={saveCurrent} hitSlop={8} accessibilityLabel={t('saveSearch')}>
              <Text style={[LumenType.sectionLabel, { paddingHorizontal: Spacing.md2, paddingTop: Spacing.md3 }]} color={c.onSurface}>{t('saveButton')}</Text>
            </Pressable>
          </View>
        }
        renderItem={({ item, index }) => (
          <CardRow index={index} count={results.length}>
            <ResultRow entry={item} query={state.query} highlight={!glob && !filters.content} onPress={() => openSearchResult(router, host, item, rootPath)} />
          </CardRow>
        )}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <View style={{ paddingTop: insets.top, backgroundColor: c.surfaceContainerLowest, borderBottomLeftRadius: Radii.sheet, borderBottomRightRadius: Radii.sheet, elevation: 3 }}>
        <SearchBarRow
          value={text}
          onChange={onChange}
          onSubmit={() => run(text)}
          placeholder={t('searchHint')}
          onClear={() => {
            onChange('');
            run('');
          }}
        />
        <SearchFold
          open={filterOpen}
          onToggle={toggleFold}
          filters={filters}
          onChange={apply}
          summary={`${scope} · ${labels.type}`}
          folder={labels.folder}
          canSearchContent={canSearchContent}
          defaultFromHere={!onlyEverywhere}
          resultCount={state.query === '' || state.loading || state.error ? null : results.length}
          extra={[
            <FoldLink key="switch" label={`${t('switchComputerLabel')} · ${host.label}`} onPress={() => setSwitching(true)} />,
            <FoldLink key="all" label={t('searchScopeAllComputers')} onPress={allComputers} />,
          ]}
        />
      </View>
      <View style={{ flex: 1 }}>
        {glob && state.query !== '' && <GlobIndicator />}
        {banner && <TruncationBanner message={banner} />}
        <View style={{ flex: 1 }}>{body}</View>
        {filterOpen ? <RNPressable accessibilityLabel={t('cancelButton')} onPress={toggleFold} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.scrim }} /> : null}
      </View>
      <SearchComputer host={host} open={switching} onClose={() => setSwitching(false)} />
    </View>
  );
}

/** The computer switcher, to search another computer. */
function SearchComputer({ host, open, onClose }: { host: Host; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { hosts, reload } = useWorkspaces();
  return (
    <ComputerSwitcherSheet
      visible={open}
      hosts={hosts ?? [host]}
      selectedId={host.id}
      onClose={onClose}
      onSelect={(h) => {
        if (h.id !== host.id) router.replace({ pathname: '/host/[id]/search', params: { id: h.id } });
      }}
      onReview={(h) => router.push({ pathname: '/host/[id]/trust', params: { id: h.id } })}
      onPair={(address) => router.push({ pathname: PAIR_ROUTE, params: { address } })}
      onAdd={() => router.push(PAIR_ROUTE)}
      onManage={() => router.push('/workspaces')}
      onChanged={reload}
    />
  );
}

