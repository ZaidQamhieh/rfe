import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, FlatList, RefreshControl, ScrollView, View } from 'react-native';

import { listAllEntries } from '../../core/api/listAll';
import { can, type Entry } from '../../core/api/models';
import { ignoreError } from '../../core/log';
import type { Host } from '../../core/models/host';
import { Button, Chip, Pressable, Text, useDialogs, useToast } from '../../design/components';
import { useNavHidden } from '../../design/components/BottomNav';
import { useRetryBusy } from '../../design/components/useRetryBusy';
import { ClipboardPaste, Upload, Eye, EyeOff, HardDrive, Star, FileUp, LayoutGrid, RefreshCw, Route, Search, SlidersHorizontal, Trash2 } from 'lucide-react-native';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { isPinned, useCollections } from '../../state/collections';
import { useActiveHost } from '../../state/activeHost';
import { useSettings } from '../../state/settings';
import { offlineDeps } from '../offline/offlineDeps';
import { MAX_OFFLINE_FILE_BYTES, precachePinnedFolder } from '../offline/offlineBodies';
import { markPinSynced, pinSyncPending, refreshPinnedFolders } from '../offline/pinSync';
import { humanizeError } from '../../core/humanizeError';
import { fetchPreviewFile } from '../preview/previewFile';
import { isPreviewable, previewableSiblings } from '../preview/previewKind';
import { usePreviewSession } from '../preview/session';
import { useExternalActions } from '../preview/useExternalActions';
import { enqueueDownloads } from '../transfers/enqueueDownloads';
import { startFolderPoll } from './folderPoll';
import { BrowseHeader, SelectionBar, SelectionHeader, type OverflowAction, type SelectionChip } from './Bars';
import { BatchRenameSheet } from './BatchRenameSheet';
import { independentRenames } from './independentRenames';
import { BreadcrumbBar } from './Breadcrumb';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { CreateMenu } from './CreateMenu';
import { DestinationPicker } from './DestinationPicker';
import { RelayCopySheet } from './RelayCopySheet';
import { DayHeader, EntryGridCell } from './EntryGridCell';
import { EntryTile } from './EntryTile';
import { CardRow } from '../../design/components/Card';
import { FolderSkeleton, PreviewsOffNote, StatusBlock, type StatusAction } from './FolderStates';
import { OfflineHostBanner } from './OfflineHostBanner';
import { useThumbsDenied } from './Thumbnail';
import { useHostOffline } from '../hosts/useHostStatus';
import { thumbnails } from './thumbnails';
import { buildGridRows, cellSize, folderSummary, formatDayLabel } from './gridLogic';
import { MetaSheet } from './MetaSheet';
import { soleExtractableArchive } from './metaLogic';
import { FavoritesSheet, ViewOptionsSheet } from './Sheets';
import { useFileClipboard } from './clipboard';
import { normalizeTypedPath } from './paletteLogic';
import { transfers } from '../../core/native';
import { clientForHost, listingCache } from '../../services';
import { atRoot, currentPath } from './explorerStore';
import { basenameOf, buildPathStackWithinRoot, folderLabel, isSameFolder, parentDirOf } from './paths';
import { toggleFavoriteToast } from './favoriteToggle';
import { pathsText, selectedBytes } from './selectionLogic';
import { filterByTag } from './tagFilter';
import { ToolsRow } from './ToolsRow';
import { useExplorer } from './useExplorer';
import { useFileActions } from './useFileActions';
import { refreshFileCapabilities, useFileCapabilities } from './useFileCapabilities';

/** Photo grid (mockup `.grid3`): three columns with 2 dp between cells. */
const GRID_COLUMNS = 3;
const GRID_GAP = 2;
/** Side inset of the filter chips (rows themselves run edge to edge). */
const INSET = 16;

const fetchOfflineFile = (h: Host, e: Entry) => fetchPreviewFile(h, e, MAX_OFFLINE_FILE_BYTES);

/**
 * Files tab body for one host root: list/grid browsing, selection, clipboard operations, favorites, bookmarks and pinning.
 * [onLeaveRoot] goes back to the host's list of shared folders or drives; absent when there is nothing above [rootPath].
 */
export function ExplorerScreen({ host, rootPath, initialPath, onLeaveRoot }: { host: Host; rootPath: string; initialPath?: string; onLeaveRoot?: () => void }) {
  const c = useScheme();
  const router = useRouter();
  const toast = useToast();
  const dialogs = useDialogs();
  const { ex, state, view, display, hidden, hiddenCount } = useExplorer(host, rootPath);
  // Watched here so the open folder learns the computer stopped answering without waiting for its next listing.
  const { offline: hostOffline } = useHostOffline(host);
  const actions = useFileActions(host, ex);
  const collections = useCollections();
  const clip = useFileClipboard((s) => s.clip);
  const [createOpen, setCreateOpen] = useState(false);
  const caps = useFileCapabilities(host);
  const previewsOff = useThumbsDenied(host.id);
  const [viewOpen, setViewOpen] = useState(false);
  const [favOpen, setFavOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [metaEntry, setMetaEntry] = useState<Entry | null>(null);
  // A tag filter applies only to the folder it was picked in.
  const [tagFilter, setTagFilter] = useState<{ path: string; tag: string } | null>(null);
  // A type filter (images, documents, ...) applies only to the folder it was picked in, like the tag filter.
  // Move to / Copy to: the destination sheet is open for the current selection.
  const [pickFor, setPickFor] = useState<'move' | 'copy' | null>(null);
  // Copy to another computer: the chooser sheet is open for the current selection.
  const [relayOpen, setRelayOpen] = useState(false);
  const [width, setWidth] = useState(0);
  // Selection mode entered from the footer "Select" button; long-press also selects without it.
  const [selectMode, setSelectMode] = useState(false);
  const hadSelection = useRef(false);

  useEffect(() => {
    if (initialPath && initialPath !== rootPath) ex.jumpTo(initialPath);
  }, [ex, initialPath, rootPath]);

  // Once per launch, while the host is reachable, bring its pinned folders up to date in the background.
  const online = !state.loading && !state.error && !state.offline;
  useEffect(() => {
    if (!online || !pinSyncPending(host.id)) return;
    const paths = useCollections.getState().pins.filter((p) => p.hostId === host.id).map((p) => p.remotePath);
    if (paths.length === 0) return markPinSynced(host.id);
    void (async () => {
      const client = await clientForHost(host);
      const result = await refreshPinnedFolders(paths, {
        listAll: async (path) => {
          return listAllEntries((cursor) => client.list(path, { cursor }));
        },
        storeListing: (path, entries) => listingCache.put(host.id, path, entries),
        precache: (entries) => precachePinnedFolder(offlineDeps, host, entries, fetchOfflineFile),
      });
      if (result.folders > 0) markPinSynced(host.id);
    })().catch(ignoreError('pin sync'));
  }, [online, host]);

  // A finished upload into the folder on screen shows up without a manual refresh.
  useEffect(
    () =>
      transfers.subscribe((r) => {
        if (r.direction === 'UPLOAD' && r.state === 'DONE' && r.hostId === host.id && parentDirOf(r.remotePath) === currentPath(ex.getState())) void ex.refresh();
      }),
    [ex, host.id],
  );

  // Files added on the computer by other programs, or a revoked phone, show up without a manual refresh: the open folder is read again every few seconds while this screen is in front.
  useFocusEffect(useCallback(() => startFolderPoll(() => ex.quietRefresh(), () => AppState.currentState === 'active'), [ex]));

  // Leave selection mode once the last selected item is gone (after an action or by unticking it).
  const selectedCount = state.selected.size;
  useEffect(() => {
    if (selectedCount > 0) hadSelection.current = true;
    else if (hadSelection.current) {
      hadSelection.current = false;
      setSelectMode(false);
    }
  }, [selectedCount]);
  const endSelection = useCallback(() => {
    hadSelection.current = false;
    setSelectMode(false);
    ex.clearSelection();
  }, [ex]);

  // Hardware back: end selection, then go up a folder, then leave the tab.
  // Only while this screen is focused, so a pushed screen (preview, meta) gets Back first.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        const s = ex.getState();
        if (s.selected.size > 0 || selectMode) {
          endSelection();
          return true;
        }
        if (ex.popDirectory()) return true;
        // At the top of a shared folder, Back returns to the shared-folder list before it leaves the tab.
        if (onLeaveRoot) {
          onLeaveRoot();
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, [ex, selectMode, endSelection, onLeaveRoot]),
  );

  const path = currentPath(state);
  const activeTag = tagFilter?.path === path ? tagFilter.tag : null;
  const setActiveTag = (tag: string | null) => setTagFilter(tag ? { path, tag } : null);
  const isFav = collections.favorites.some((f) => f.hostId === host.id && f.path === path);
  const pinnedHere = isPinned(collections.pins, host.id, path);
  const favPaths = useMemo(() => new Set(collections.favorites.filter((f) => f.hostId === host.id).map((f) => f.path)), [collections.favorites, host.id]);
  const pinPaths = useMemo(() => new Set(collections.pins.filter((p) => p.hostId === host.id).map((p) => p.remotePath)), [collections.pins, host.id]);
  const taggedPaths = useMemo(() => new Set(collections.bookmarks.filter((b) => b.hostId === host.id && activeTag && b.tag === activeTag).map((b) => b.remotePath)), [collections.bookmarks, host.id, activeTag]);
  const tags = useMemo(() => {
    const visible = new Set(display.map((e) => e.path));
    return [...new Set(collections.bookmarks.filter((b) => b.hostId === host.id && b.tag && visible.has(b.remotePath)).map((b) => b.tag!))];
  }, [collections.bookmarks, display, host.id]);
  const byTag = filterByTag(display, activeTag, taggedPaths);

  const openPreview = usePreviewSession((x) => x.open);
  const startPreview = useCallback(
    (e: Entry) => {
      // Swipe order follows what is on screen (sorted, visibility- and tag-filtered).
      const sib = previewableSiblings(byTag, e);
      const onChanged = () => void ex.refresh();
      openPreview(sib.index >= 0 ? { host, entries: sib.entries, index: sib.index, onChanged } : { host, entries: [e], index: 0, onChanged });
      router.push('/preview');
    },
    [ex, host, router, openPreview, byTag],
  );
  const openEntry = useCallback(
    async (e: Entry) => {
      const s = ex.getState();
      if (selectMode || s.selected.size > 0) return ex.toggleSelect(e.path);
      if (e.isDir) return ex.navigate(e.path);
      // Files without a previewer still have actions (download, extract, share link, details).
      if (!isPreviewable(e)) return setMetaEntry(e);
      startPreview(e);
    },
    [ex, selectMode, startPreview],
  );

  async function toggleFavorite() {
    await toggleFavoriteToast((o) => collections.toggleFavorite(o), toast, { hostId: host.id, path, name: folderLabel(path), isFav });
  }

  async function togglePin() {
    if (pinnedHere) return void (await collections.unpin(host.id, path));
    await collections.pin(host.id, path);
    // Fetch the folder's files in the background so they open offline (each fetch stores its encrypted copy).
    // Page through the whole folder: the screen may hold only the first page.
    void (async () => {
      let all: Entry[];
      try {
        const client = await clientForHost(host);
        all = await listAllEntries((cursor) => client.list(path, { cursor }));
      } catch (e) {
        toast.error(humanizeError(e));
        return;
      }
      await precachePinnedFolder(offlineDeps, host, all, fetchOfflineFile);
    })().catch(ignoreError('pin precache'));
  }

  async function bookmark(e: Entry) {
    const already = collections.bookmarks.some((b) => b.hostId === host.id && b.remotePath === e.path);
    if (already) {
      const ok = await dialogs.confirm({ title: t('removeBookmarkTitle'), description: t('removeBookmarkBody', { name: e.name }), confirmLabel: t('phonesRemove'), cancelLabel: t('cancelButton') });
      if (ok) await collections.removeBookmark(host.id, e.path);
      return;
    }
    const tag = await dialogs.prompt({ title: t('bookmarkTitle', { name: e.name }), placeholder: t('tagOptionalPlaceholder'), confirmLabel: t('saveButton'), allowEmpty: true });
    if (tag === null) return;
    await collections.addBookmark({ hostId: host.id, remotePath: e.path, ...(tag ? { tag } : {}) });
  }

  /** Long-press starts a selection; with one already going it extends the selection up to the pressed item. */
  function longPressEntry(e: Entry) {
    const picked = ex.getState().selected;
    // On an item that is already selected a long-press still unselects it.
    if (picked.size > 0 && !picked.has(e.path)) ex.selectRange(byTag, e.path);
    else ex.toggleSelect(e.path);
  }

  async function copySelectedPaths() {
    const sel = ex.getState().selected;
    if (sel.size === 0) return;
    await Clipboard.setStringAsync(pathsText(state.entries, sel));
    toast.success(t('pathsCopied', { count: sel.size }));
  }

  function bookmarkSelected() {
    const [only] = ex.getState().selected;
    const entry = state.entries.find((e) => e.path === only);
    if (!entry) return;
    ex.clearSelection();
    bookmark(entry).catch(ignoreError('bookmark'));
  }

  function detailsOfSelected() {
    const [only] = ex.getState().selected;
    const entry = state.entries.find((e) => e.path === only);
    if (!entry) return;
    ex.clearSelection();
    setMetaEntry(entry);
  }

  async function downloadSelected() {
    const { selected, entries } = ex.getState();
    // A folder has no single file to fetch; queuing it only produced a failed row.
    const folders = new Set(entries.filter((e) => e.isDir).map((e) => e.path));
    const paths = [...selected].filter((p) => !folders.has(p));
    const skipped = paths.length < selected.size;
    if (paths.length === 0) return skipped ? toast.info(t('foldersNotDownloaded')) : undefined;
    try {
      await enqueueDownloads(host, paths);
      ex.clearSelection();
      // One message: a second toast would replace the first before it could be read.
      toast.success(t(skipped ? 'queuedSkippingFolders' : 'queuedNDownloads', { count: paths.length }));
    } catch (e) {
      toast.error(humanizeError(e));
    }
  }

  // One handler per overflow action: the type requires an entry for every action, so none can be dropped.
  const overflowHandlers: Record<OverflowAction, () => void> = {
    dual: () => router.navigate('/dual'),
    newItem: () => setCreateOpen(true),
    toggleFavorite: () => void toggleFavorite(),
    viewOptions: () => setViewOpen(true),
    favorites: () => setFavOpen(true),
    pinOffline: () => void togglePin(),
    transfers: () => router.navigate('/transfers'),
    trash: () => router.push('/trash'),
    commandPalette: () => setPaletteOpen(true),
  };
  const onOverflow = (a: OverflowAction) => overflowHandlers[a]();

  const goToPath = async () => {
    const typed = await dialogs.prompt({ title: t('goToPathTitle'), placeholder: t('goToPathPlaceholder'), confirmLabel: t('goButton'), mono: true });
    const target = typed === null ? null : normalizeTypedPath(typed);
    if (!target) return;
    // A path outside the shared folder lands back on its top, so say why nothing moved.
    if (buildPathStackWithinRoot(rootPath, target).length === 1 && !isSameFolder(target, rootPath)) toast.error(t('goToPathOutside'));
    else ex.jumpTo(target);
  };
  const refreshAll = () => { refreshFileCapabilities(); return ex.refresh(); };
  const retryBusy = useRetryBusy(refreshAll);
  const foldersFirst = useSettings((s) => s.state.app.foldersFirst);
  const toggleGrid = () => void useSettings.getState().setApp('gridView', !view.gridView);
  const paletteActions: PaletteAction[] = [
    { id: 'search', label: t('searchButton'), icon: Search, run: () => router.push({ pathname: '/host/[id]/search', params: { id: host.id, path } }) },
    { id: 'refresh', label: t('refreshTooltip'), icon: RefreshCw, run: () => refreshAll() },
    { id: 'grid', label: t('toggleGridList'), icon: LayoutGrid, run: toggleGrid },
    { id: 'view', label: t('viewOptionsTitle'), icon: SlidersHorizontal, run: () => setViewOpen(true) },
    { id: 'favorites', label: t('favoritesTitle'), icon: Star, run: () => setFavOpen(true) },
    { id: 'transfers', label: t('transfersMenuItem'), icon: FileUp, run: () => router.navigate('/transfers') },
    { id: 'usage', label: t('usageMenuItem'), icon: HardDrive, run: () => router.push({ pathname: '/host/[id]/usage', params: { id: host.id, path } }) },
    { id: 'trash', label: t('trashTitle'), icon: Trash2, run: () => router.push('/trash') },
    { id: 'goto', label: t('navigateToPath'), icon: Route, run: () => void goToPath() },
  ];

  const showMore = state.nextCursor !== null && !activeTag;
  const showHidden = hiddenCount > 0 && !activeTag;
  const multi = selectMode || state.selected.size > 0;
  const soleArchive = soleExtractableArchive(state.entries, state.selected);
  const external = useExternalActions(host);
  // The selection bar takes the bottom edge, so the nav steps aside while it is up.
  useFocusEffect(
    useCallback(() => {
      useNavHidden.getState().setHidden(multi);
      return () => useNavHidden.getState().setHidden(false);
    }, [multi]),
  );
  const selectedPaths = useMemo(() => [...state.selected], [state.selected]);
  const showPaste = clip !== null && clip.paths.length > 0 && clip.hostId === host.id && can(caps, 'modify');
  // These need the computer now and are not queued, so they show grayed while it is offline.
  const needsPcOff = hostOffline || state.offline;

  const picked = state.entries.filter((e) => state.selected.has(e.path));
  const onlyFiles = picked.every((e) => !e.isDir);
  const some = selectedCount > 0;
  // The tools behind the selection bar's More cell.
  const selectionTools: SelectionChip[] = [
    { key: 'invert', label: t('selInvert'), emoji: 'counterclockwise_arrows_button', onPress: () => ex.invertSelection(byTag) },
    ...(can(caps, 'modify') && selectedCount === 1 ? [{ key: 'rename', label: t('renameButton'), emoji: 'memo' as const, onPress: () => void actions.renameOne(selectedPaths[0]) }] : []),
    ...(can(caps, 'modify') && selectedCount > 1 ? [{ key: 'batchRename', label: t('batchRenameTooltip'), emoji: 'memo' as const, onPress: () => setRenameOpen(true) }] : []),
    ...(some ? [{ key: 'paths', label: t('copyPathsTooltip', { count: selectedCount }), emoji: 'clipboard' as const, onPress: () => void copySelectedPaths() }] : []),
    ...(some && can(caps, 'modify') ? [{ key: 'dup', label: t('duplicateButton'), emoji: 'card_index_dividers' as const, disabled: needsPcOff, onPress: () => void actions.duplicateSelection() }] : []),
    ...(some && can(caps, 'modify') && can(caps, 'delete') ? [{ key: 'moveTo', label: t('selMoveTo'), emoji: 'open_file_folder' as const, disabled: needsPcOff, onPress: () => setPickFor('move') }] : []),
    ...(some && can(caps, 'modify') ? [{ key: 'copyTo', label: t('selCopyTo'), emoji: 'file_folder' as const, disabled: needsPcOff, onPress: () => setPickFor('copy') }] : []),
    ...(some && can(caps, 'download') && onlyFiles ? [{ key: 'relay', label: t('selSendToPc'), emoji: 'desktop_computer' as const, disabled: needsPcOff, onPress: () => setRelayOpen(true) }] : []),
    // Not grayed offline: a file already previewed can still be handed over, and otherwise the failure says why.
    ...(some && can(caps, 'download') && onlyFiles ? [{ key: 'share', label: t('shareTooltip'), emoji: 'satellite_antenna' as const, onPress: () => void external.shareAll(picked) }] : []),
    ...(some && can(caps, 'modify') && soleArchive ? [{ key: 'extract', label: t('extractButton'), emoji: 'package' as const, disabled: needsPcOff, onPress: () => void actions.extractArchive(soleArchive) }] : []),
    ...(picked.length === 2 && onlyFiles ? [{ key: 'compare', label: t('compareTooltip'), emoji: 'page_facing_up' as const, onPress: () => void actions.compareSelection() }] : []),
    ...(selectedCount === 1 ? [{ key: 'details', label: t('detailsButton'), emoji: 'information' as const, onPress: () => detailsOfSelected() }] : []),
    ...(selectedCount === 1 ? [{ key: 'bookmark', label: t('bookmarkButton'), emoji: 'pushpin' as const, onPress: () => bookmarkSelected() }] : []),
  ];

  const back = atRoot(state) ? onLeaveRoot : () => void ex.popDirectory();
  const header = multi ? (
    <SelectionHeader count={selectedCount} bytes={selectedBytes(state.entries, state.selected)} all={byTag.length > 0 && byTag.every((x) => state.selected.has(x.path))} onClose={endSelection} onSelectAll={() => ex.selectAll(byTag)} onClearSelection={ex.clearSelection} />
  ) : (
    <BrowseHeader
      title={folderLabel(path)}
      onBack={back}
      backLabel={t('folderBackTooltip')}
      isFav={isFav}
      isCurrentFolderPinned={pinnedHere}
      canPin={can(caps, 'download')}
      canCreate={can(caps, 'modify') || can(caps, 'upload')}
      onSearch={() => router.push({ pathname: '/host/[id]/search', params: { id: host.id, path } })}
      searchDisabled={hostOffline || state.offline}
      onOverflow={onOverflow}
    />
  );
  const reading = state.loading && state.entries.length === 0;
  // Path and tools stay pinned under the header (mockup `.path` and `.tools`); selection mode drops the tools row (its tools sit behind the bar's More).
  const pathAndTools = (
    <View>
      <BreadcrumbBar pathStack={state.pathStack} onNavigateTo={ex.navigateTo} onJumpTo={ex.jumpTo} rootLabel={host.label} />
      {!multi && (byTag.length > 0 || reading) ? (
        <ToolsRow summary={folderSummary(byTag, showMore)} reading={reading} sort={view.sort} gridView={view.gridView} onSort={() => setViewOpen(true)} onToggleGrid={toggleGrid} />
      ) : null}
    </View>
  );
  // Tag and kind filters scroll with the entries.
  const filterRows = (
    <View>
      {tags.length > 0 && <ChipRow items={tags} labelOf={(tag) => tag} active={activeTag} onChange={setActiveTag} />}
    </View>
  );

  // Photo grid: three equal cells per line; with a sort by date each day gets a header line.
  const cell = cellSize(width, GRID_COLUMNS, GRID_GAP);
  const gridRows = useMemo(
    () => (view.gridView ? buildGridRows(byTag, GRID_COLUMNS, { byDay: view.sort.field === 'date', label: (d) => (d ? formatDayLabel(d) : t('undatedLabel')) }) : []),
    [byTag, view.gridView, view.sort.field],
  );

  let body: React.ReactNode;
  if (reading) body = <FolderSkeleton />;
  else if (state.error && state.entries.length === 0) {
    // The saved folder is no longer one this device may browse (the computer's allowed folders changed): retrying cannot help, so offer the list of shared folders again.
    const rootRejected = state.errorCode === 'FORBIDDEN' && atRoot(state);
    const errorActions: StatusAction[] = [
      { label: t('retryButton'), onPress: retryBusy.run, busy: retryBusy.busy, icon: (k) => <RefreshCw size={20} color={k} /> },
      ...(rootRejected ? [{ label: t('chooseAnotherFolder'), onPress: () => { const cur = useActiveHost.getState().active; if (cur) useActiveHost.getState().setActive({ ...cur, rootPath: undefined, initialPath: undefined }); } }] : []),
    ];
    body = <StatusBlock emoji="desktop_computer" off title={t('folderErrorTitle')} hint={state.error} actions={errorActions} />;
  } else if (byTag.length === 0 && state.entries.length > 0) {
    // Everything is hidden by a tag or kind filter: say so and offer the way back.
    body = (
      <View>
        {filterRows}
        <StatusBlock title={t('noMatchesMessage')} hint={t('noMatchesHint')} actions={[{ label: t('showAllButton'), onPress: () => { setTagFilter(null); } }]} />
      </View>
    );
  } else if (byTag.length === 0) {
    const emptyActions: StatusAction[] = [
      ...(can(caps, 'upload') ? [{ label: t('sendFilesHere'), onPress: () => void actions.upload(), icon: (k: string) => <Upload size={20} color={k} /> }] : []),
      ...(can(caps, 'modify') ? [{ label: t('newFolderButton'), onPress: () => void actions.createNamed(true) }] : []),
    ];
    body = <StatusBlock emoji="open_file_folder" title={t('emptyFolderMessage')} hint={emptyActions.length > 0 ? t('emptyFolderHint') : undefined} actions={emptyActions} />;
  } else {
    const footer = (
      <>
        {showMore && state.loadMoreError !== null && (
          <View style={{ paddingVertical: Spacing.md, paddingHorizontal: 18, alignItems: 'center', gap: Spacing.sm }}>
            <Text style={LumenType.meta} muted>{t('loadMoreFailed', { error: state.loadMoreError })}</Text>
            <Button size="md" kind="neutral" label={t('retryButton')} onPress={() => void ex.loadMore({ retry: true })} />
          </View>
        )}
        {showMore && state.loadMoreError === null && <View style={{ paddingVertical: Spacing.lg, alignItems: 'center' }}>{state.loadingMore ? <ActivityIndicator /> : <View style={{ height: 24 }} />}</View>}
        {showHidden && (
          <Pressable onPress={ex.toggleShowHidden} accessibilityLabel={`${t('nHidden', { count: hiddenCount })} ${state.showHidden ? t('hideLabel') : t('showLabel')}`}>
            <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: Spacing.sm, padding: Spacing.md }}>
              {state.showHidden ? <EyeOff size={18} color={c.onSurfaceVariant} /> : <Eye size={18} color={c.onSurfaceVariant} />}
              <Text style={LumenType.meta} muted>{`${t('nHidden', { count: hiddenCount })} · `}</Text>
              <Text style={LumenType.name} color={c.primary}>{state.showHidden ? t('hideLabel') : t('showLabel')}</Text>
            </View>
          </Pressable>
        )}
      </>
    );
    const common = {
      onEndReached: () => showMore && void ex.loadMore(),
      onEndReachedThreshold: 0.6,
      refreshControl: <RefreshControl refreshing={state.loading} onRefresh={() => { thumbnails.forgetDenied(host.id); void refreshAll(); }} />,
      ListFooterComponent: footer,
      ListHeaderComponent: (
        <View>
          {filterRows}
          {previewsOff && <PreviewsOffNote />}
        </View>
      ),
    };
    body = view.gridView ? (
      <FlatList
        key="grid"
        {...common}
        contentContainerStyle={{ paddingTop: Spacing.md2 }}
        data={gridRows}
        keyExtractor={(r) => r.key}
        renderItem={({ item }) =>
          item.type === 'day' ? (
            <DayHeader label={item.label} count={item.count} />
          ) : (
            <View style={{ flexDirection: 'row', gap: GRID_GAP, marginBottom: GRID_GAP }}>
              {item.entries.map((e) => (
                <View key={e.path} style={{ opacity: hidden.has(e.path) ? 0.55 : 1 }}>
                  <EntryGridCell entry={e} hostId={host.id} size={cell} selected={state.selected.has(e.path)} multiSelect={multi} isFavorite={favPaths.has(e.path)} isPinned={pinPaths.has(e.path)} onPress={() => openEntry(e)} onLongPress={() => longPressEntry(e)} />
                </View>
              ))}
            </View>
          )
        }
      />
    ) : (
      <FlatList
        key="list"
        {...common}
        data={byTag}
        keyExtractor={(e: Entry) => e.path}
        contentContainerStyle={{ paddingTop: Spacing.md2, paddingBottom: INSET }}
        renderItem={({ item, index }) => (
          <CardRow index={index} count={byTag.length}>
          <View style={{ opacity: hidden.has(item.path) ? 0.55 : 1 }}>
            <EntryTile entry={item} hostId={host.id} density={view.density} selected={state.selected.has(item.path)} multiSelect={multi} isFavorite={favPaths.has(item.path)} isPinned={pinPaths.has(item.path)} onPress={() => openEntry(item)} onLongPress={() => longPressEntry(item)} onPeek={isPreviewable(item) ? () => openEntry(item) : undefined} onSelect={() => ex.toggleSelect(item.path)} />
          </View>
          </CardRow>
        )}
      />
    );
  }

  return (
    <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {header}
      {(state.offline || (hostOffline && !state.loading && !state.error)) && <OfflineHostBanner host={host} cachedAt={state.listedAt} />}
      {pathAndTools}
      {showPaste && !multi && (
        <View style={{ flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.md2, paddingVertical: 6 }}>
          <Button label={t('pasteNItems', { count: clip!.paths.length })} renderIcon={(c) => <ClipboardPaste size={16} color={c} />} kind="tonal" size="s" disabled={needsPcOff} onPress={() => void actions.paste()} />
          <Button label={t('dismissButton')} kind="neutral" size="s" onPress={() => useFileClipboard.getState().clear()} />
        </View>
      )}
      <View style={{ flex: 1 }}>{body}</View>
      {multi && (
        <SelectionBar tools={selectionTools} count={state.selected.size} onCut={actions.cutSelection} onCopy={actions.copySelection} onCompress={actions.compressSelected} onDownload={downloadSelected} onDelete={actions.confirmDelete} caps={caps} offline={needsPcOff} />
      )}
      <CreateMenu
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onNewFolder={() => void actions.createNamed(true)}
        onNewFile={() => void actions.createNamed(false)}
        onUpload={can(caps, 'upload') ? () => void actions.upload() : undefined}
        onPaste={showPaste ? () => void actions.paste() : undefined}
        pasteLabel={showPaste ? t('pasteNItems', { count: clip!.paths.length }) : undefined}
        pasteDisabled={needsPcOff}
        canModify={can(caps, 'modify')}
      />
      <ViewOptionsSheet visible={viewOpen} onClose={() => setViewOpen(false)} gridView={view.gridView} density={view.density} foldersFirst={foldersFirst} sort={view.sort} showHidden={state.showHidden} hiddenCount={hiddenCount} onToggleShowHidden={ex.toggleShowHidden} />
      <CommandPalette visible={paletteOpen} actions={paletteActions} onClose={() => setPaletteOpen(false)} />
      <BatchRenameSheet
        visible={renameOpen}
        names={selectedPaths.map(basenameOf)}
        blocked={(newNames) => (needsPcOff && !independentRenames(state.entries, selectedPaths, newNames) ? t('offlineReason') : null)}
        onClose={() => setRenameOpen(false)}
        onApply={(newNames) => {
          setRenameOpen(false);
          void actions.applyBatchRename(selectedPaths, newNames);
        }}
      />
      {pickFor && (
        <DestinationPicker
          visible
          host={host}
          originPath={path}
          startPath={path}
          title={pickFor === 'move' ? t('moveToTitle') : t('copyToTitle')}
          confirmLabel={pickFor === 'move' ? t('moveToTooltip') : t('copyToTooltip')}
          onPick={(dir) => {
            const move = pickFor === 'move';
            setPickFor(null);
            void actions.transferSelectionTo(dir, move);
          }}
          onClose={() => setPickFor(null)}
        />
      )}
      {relayOpen && <RelayCopySheet source={host} paths={selectedPaths} onDone={() => { setRelayOpen(false); endSelection(); }} onClose={() => setRelayOpen(false)} />}
      {metaEntry && <MetaSheet visible host={host} entry={metaEntry} onClose={() => setMetaEntry(null)} onChanged={() => void ex.refresh()} onPreview={startPreview} />}
      <FavoritesSheet visible={favOpen} onClose={() => setFavOpen(false)} host={host} path={path} onOpen={ex.jumpTo} />
    </View>
  );
}

/** One chip per item (tag or kind); tap to show only that one, tap again (or All) to show everything. */
function ChipRow<T extends string>({ items, labelOf, active, onChange }: { items: T[]; labelOf: (item: T) => string; active: T | null; onChange: (item: T | null) => void }) {
  // One scrolling row rather than wrapped rows, so filters cost a single line above the list.
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: Spacing.sm, paddingHorizontal: INSET, paddingVertical: Spacing.sm, alignItems: 'center' }}>
      {active && <Chip label={t('filterAllChip')} onPress={() => onChange(null)} />}
      {items.map((item) => <Chip key={labelOf(item)} label={labelOf(item)} selected={active === item} onPress={() => onChange(active === item ? null : item)} />)}
    </ScrollView>
  );
}

