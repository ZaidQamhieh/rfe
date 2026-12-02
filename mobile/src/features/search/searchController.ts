import { createStore, type StoreApi } from 'zustand/vanilla';

import type { AgentClient } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import { isGlobQuery, minBytesFor, queryForMode, resolveDatePreset, sortByRelevance, type SearchFilters } from './searchLogic';

export type SearchState = { query: string; loading: boolean; error: string | null; raw: Entry[]; truncated: boolean; timeBudgetHit: boolean; glob: boolean };

export type SearchDeps = {
  getClient: () => Promise<Pick<AgentClient, 'search'>>;
  humanize: (e: unknown) => string;
  /** Called with the query after a search that returned results successfully (feeds the recent-searches list). */
  onSearched: (q: string) => void;
  now?: () => Date;
};

export interface SearchController {
  /** Runs [value] under [filters]; `currentPath` is the search root when `filters.fromHere`. An empty value clears results. */
  run(value: string, filters: SearchFilters, currentPath: string): Promise<void>;
}

/** Hands out run numbers and tells whether one is still the latest, so a slow answer to an older run is dropped. */
export function createLatestRun(): { start(): number; isLatest(run: number): boolean } {
  let latest = 0;
  return { start: () => ++latest, isLatest: (run) => run === latest };
}

const EMPTY: SearchState = { query: '', loading: false, error: null, raw: [], truncated: false, timeBudgetHit: false, glob: false };

/**
 * Search state machine. Each run takes a generation number, so an older, slower response can never replace the
 * results of a newer query (the transport has no cancellation, so this is the guard).
 */
export function createSearchController(deps: SearchDeps): StoreApi<SearchState> & SearchController {
  const store = createStore<SearchState>(() => EMPTY);
  const runs = createLatestRun();
  const api: SearchController = {
    async run(value, filters, currentPath) {
      const q = value.trim();
      const gen = runs.start();
      if (q === '') {
        store.setState(EMPTY);
        return;
      }
      // Glob mode when the query is sent as a pattern: a wildcard in a substring search, or a glob or regex mode (not for content search).
      const glob = !filters.content && (filters.mode !== 'substring' || isGlobQuery(q));
      store.setState({ query: q, loading: true, error: null, glob });
      try {
        const client = await deps.getClient();
        const res = await client.search({
          q: filters.content ? q : queryForMode(q, filters.mode),
          content: filters.content || undefined,
          root: filters.fromHere ? currentPath : undefined,
          types: filters.categories.length ? [...filters.categories] : undefined,
          minSize: minBytesFor(filters.size),
          modifiedAfter: resolveDatePreset(filters.date, (deps.now ?? (() => new Date()))()),
        });
        if (!runs.isLatest(gen)) return;
        store.setState({ loading: false, raw: sortByRelevance(res.entries, q), truncated: res.truncated, timeBudgetHit: res.timeBudgetHit });
        deps.onSearched(q);
      } catch (e) {
        if (runs.isLatest(gen)) store.setState({ loading: false, error: deps.humanize(e), raw: [], truncated: false, timeBudgetHit: false });
      }
    },
  };
  return Object.assign(store, api);
}