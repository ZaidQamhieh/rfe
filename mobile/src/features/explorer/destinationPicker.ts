import { invalidNameReason } from './nameValidation';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { AgentApiError, type AgentClient } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import { isEntryHiddenInPicker, type VisibilityPrefs } from '../../core/visibility';
import { buildPathStack, buildPathStackWithinRoot, joinRemotePath } from './paths';
import { resolveRoots } from './rootResolution';
import { humanizeError } from '../../core/humanizeError';
import { t } from '../../i18n';

export type PickerState = {
  pathStack: string[];
  /** Folders of the current directory in server order (the picker offers no sorting). */
  folders: Entry[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  /** The error of the last page fetch that failed; cleared when the next fetch starts. */
  loadMoreError: string | null;
  nextCursor: string | null;
  /** True once the shared folders were read and `pathStack` starts at one; until then its upper folders must not be offered. */
  rootsKnown: boolean;
};

export type PickerDeps = {
  hostId: string;
  startPath: string;
  getClient: () => Promise<Pick<AgentClient, 'list' | 'createFolder'>>;
  /** The folders the computer lets this phone use; empty when it does not restrict them. */
  roots: () => Promise<string[]>;
  visibility: () => VisibilityPrefs;
  humanize: (e: unknown) => string;
};

export interface Picker {
  load(): Promise<void>;
  loadMore(): Promise<void>;
  navigate(path: string): void;
  navigateTo(index: number): void;
  createFolder(name: string): Promise<void>;
}

export const pickerPath = (s: PickerState) => s.pathStack[s.pathStack.length - 1];

/** Plain wording for a failed destination: names why the computer refused a folder, else the usual error message. */
export const destinationError = (e: unknown): string => (e instanceof AgentApiError && e.code === 'FORBIDDEN' ? t('destinationRefused') : humanizeError(e));

/** Breadcrumb for [path] starting at the shared folder that holds it; a path outside every shared folder opens the first one. */
function stackWithinRoots(roots: string[], path: string): string[] {
  if (roots.length === 0) return buildPathStack(path);
  const res = resolveRoots({ roots, accessDenied: false }, null, path);
  return res.kind === 'select' ? buildPathStackWithinRoot(res.rootPath, path) : [roots[0]];
}

/**
 * Folder-only browser used as a Move/Copy/Save-to destination. Every load takes a generation number so a
 * slow response for a folder the user already left (A -> B -> A) cannot overwrite the current listing (PR-34).
 */
export function createDestinationPicker(deps: PickerDeps): StoreApi<PickerState> & Picker {
  const store = createStore<PickerState>(() => ({ pathStack: buildPathStack(deps.startPath), folders: [], loading: false, loadingMore: false, error: null, loadMoreError: null, nextCursor: null, rootsKnown: false }));
  let generation = 0;
  const get = store.getState;
  const set = (p: Partial<PickerState>) => store.setState(p);
  const keep = (e: Entry) => e.isDir && !isEntryHiddenInPicker(e, deps.visibility());

  const api: Picker = {
    async load() {
      const gen = ++generation;
      // A page fetch the user left behind by navigating never finishes its bookkeeping, so its flag is cleared here.
      set({ loading: true, loadingMore: false, error: null, loadMoreError: null, nextCursor: null });
      try {
        if (!get().rootsKnown) {
          const roots = await deps.roots();
          if (gen !== generation) return;
          set({ pathStack: stackWithinRoots(roots, pickerPath(get())), rootsKnown: true });
        }
        const listing = await (await deps.getClient()).list(pickerPath(get()));
        if (gen !== generation) return;
        set({ loading: false, folders: listing.entries.filter(keep), error: null, nextCursor: listing.nextCursor ?? null });
      } catch (e) {
        if (gen === generation) set({ loading: false, error: deps.humanize(e) });
      }
    },
    async loadMore() {
      const s = get();
      if (s.loading || s.loadingMore || s.nextCursor === null) return;
      const gen = ++generation;
      set({ loadingMore: true, loadMoreError: null });
      try {
        const listing = await (await deps.getClient()).list(pickerPath(s), { cursor: s.nextCursor });
        if (gen !== generation) return;
        set({ folders: [...get().folders, ...listing.entries.filter(keep)], loadingMore: false, nextCursor: listing.nextCursor ?? null });
      } catch (e) {
        // Keeps the rows shown and records the error; the next scroll retries.
        if (gen === generation) set({ loadingMore: false, loadMoreError: deps.humanize(e) });
      }
    },
    navigate(path) {
      // The old folder's rows would otherwise show under the new path and hide a load error.
      set({ pathStack: [...get().pathStack, path], folders: [] });
      void api.load();
    },
    navigateTo(index) {
      const s = get();
      if (index >= s.pathStack.length) return;
      set({ pathStack: s.pathStack.slice(0, index + 1), folders: [] });
      void api.load();
    },
    async createFolder(name) {
      const bad = invalidNameReason(name);
      if (bad) throw new Error(bad);
      await (await deps.getClient()).createFolder(joinRemotePath(pickerPath(get()), name));
      await api.load();
    },
  };
  return Object.assign(store, api);
}
