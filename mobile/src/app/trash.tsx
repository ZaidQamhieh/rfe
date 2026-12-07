import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';

import type { TrashEntry } from '../core/api/models';
import type { Host } from '../core/models/host';
import { formatSize, relativeOrDate } from '../core/format';
import { Button, CardRow, Emoji, ErrorRetry, Group, Loading, OfflineBanner, Pressable, Row, SectionLabel, StatePage, Text, useDialogs, useToast } from '../design/components';
import { LumenType } from '../design/lumen';
import { useScheme } from '../design/theme';
import { emojiNameFor } from '../features/explorer/entryEmoji';
import { restoreOutcome } from '../features/explorer/trashRestore';
import { folderLabel, parentPathOf } from '../features/explorer/paths';
import { explorerFor } from '../features/explorer/useExplorer';
import { useHostOffline } from '../features/hosts/useHostStatus';
import { watchForReturn } from '../features/transfers/computerReturn';
import { humanizeError } from '../core/humanizeError';
import { t } from '../i18n';
import { clientForHost } from '../services';
import { useActiveHost } from '../state/activeHost';
import { Spacing } from '../design/tokens';

/** The trash screen of the computer in use; empty until one is chosen. */
export default function Trash() {
  const active = useActiveHost((s) => s.active);
  return active ? <HostTrash host={active.host} rootPath={active.rootPath} /> : null;
}

/**
 * The agent's trash: restore to the original location, delete one item for good, or empty everything. A restore refreshes
 * the open folder. While the computer is offline the screen says so, and it reloads when the computer answers again.
 */
function HostTrash({ host, rootPath }: { host: Host; rootPath?: string }) {
  const c = useScheme();
  const toast = useToast();
  const dialogs = useDialogs();
  const { offline, status: offlineStatus } = useHostOffline(host);
  const [items, setItems] = useState<TrashEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchItems = useCallback(async (): Promise<{ items: TrashEntry[] } | { error: string }> => {
    try {
      return { items: await (await clientForHost(host)).listTrash() };
    } catch (e) {
      return { error: humanizeError(e) };
    }
  }, [host]);
  const apply = useCallback((r: { items: TrashEntry[] } | { error: string }) => {
    if ('items' in r) {
      setItems(r.items);
      setError(null);
    } else setError(r.error);
    setLoading(false);
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    apply(await fetchItems());
  }, [apply, fetchItems]);

  useEffect(() => {
    let live = true;
    void fetchItems().then((r) => live && apply(r));
    return () => {
      live = false;
    };
  }, [apply, fetchItems]);

  useEffect(() => watchForReturn([host.id], () => void load()), [host.id, load]);

  const refreshFolder = () => {
    if (rootPath) void explorerFor(host, rootPath).refresh();
  };

  async function restore(item: TrashEntry) {
    try {
      const outcome = restoreOutcome(item.name, await (await clientForHost(host)).restoreTrash([item.id]));
      if (!outcome.ok) {
        toast.error(t('restoreFailed', { error: outcome.error }));
        return;
      }
      refreshFolder();
      toast.success(t(outcome.renamed ? 'restoredAs' : 'restoredItem', { name: outcome.name }));
      await load();
    } catch (e) {
      toast.error(t('restoreFailed', { error: humanizeError(e) }));
    }
  }

  async function deleteForever(item: TrashEntry) {
    const ok = await dialogs.confirm({ title: t('deleteForeverTitle'), description: t('deleteForeverConfirm', { name: item.name }), confirmLabel: t('deleteForeverButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    try {
      await (await clientForHost(host)).emptyTrash([item.id]);
      toast.success(t('deletedForever', { name: item.name }));
      await load();
    } catch (e) {
      toast.error(t('deleteFailed', { error: humanizeError(e) }));
    }
  }

  async function emptyAll() {
    const ok = await dialogs.confirm({ title: t('emptyTrashTitle'), description: t('emptyTrashBody', { count: items?.length ?? 0 }), confirmLabel: t('emptyTrashTooltip'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    try {
      await (await clientForHost(host)).emptyTrash();
      toast.success(t('trashEmptied'));
      await load();
    } catch (e) {
      toast.error(t('emptyFailed', { error: humanizeError(e) }));
    }
  }

  const hasItems = items !== null && items.length > 0;
  let body: React.ReactNode;
  if (offline && items === null) {
    body = (
      <StatePage icon={<Emoji name="monitor" size={40} off />} title={offlineStatus} line={t('trashOfflineHint', { name: host.label })}>
        <Button size="lg" kind="filled" label={t('giTryAgain')} busy={loading} onPress={load} />
      </StatePage>
    );
  }
  else if (loading && items === null) body = <Loading />;
  else if (error && items === null) body = <ErrorRetry message={error} onRetry={load} />;
  else if (!hasItems) body = <StatePage icon={<Emoji name="trash" size={40} />} title={t('trashIsEmpty')} />;
  else {
    body = (
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
        contentContainerStyle={{ paddingBottom: Spacing.lg }}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.sm }}>
            <SectionLabel title={host.label} />
          </View>
        }
        ListFooterComponent={
          <View>
            <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md2, textAlign: 'center' }]}>
              {t('trashKeepNote')}
            </Text>
            <Group>
              <Pressable onPress={emptyAll} accessibilityLabel={t('emptyTrashTooltip')} pressedScale={1}>
                <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.md }}>
                  <View style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                    <Emoji name="trash" size={28} />
                  </View>
                  <Text color={c.stop} style={LumenType.name}>
                    {t('emptyTrashTooltip')}
                  </Text>
                </View>
              </Pressable>
            </Group>
          </View>
        }
        renderItem={({ item, index }) => (
          <CardRow index={index} count={items.length}>
            <TrashRow item={item} onRestore={() => restore(item)} onDelete={() => deleteForever(item)} />
          </CardRow>
        )}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <Stack.Screen options={{ title: t('trashTitle') }} />
      {offline && items !== null ? <OfflineBanner text={offlineStatus} /> : null}
      {body}
    </View>
  );
}

/**
 * One deleted item in the card: its picture, name and where it was (with when it was deleted and its size),
 * and under it two short bordered buttons: Restore, and Delete forever in red.
 */
function TrashRow({ item, onRestore, onDelete }: { item: TrashEntry; onRestore: () => void; onDelete: () => void }) {
  const when = item.deletedAt ? t('deletedRelative', { relative: relativeOrDate(new Date(item.deletedAt)) }) : null;
  const size = !item.isDir && item.size != null ? formatSize(item.size) : null;
  // The folder the item came from, by its name only ("From Documents"); the full path is never shown.
  const parent = item.originalPath ? parentPathOf(item.originalPath) : '';
  const from = parent && parent !== item.originalPath ? t('phKeptFrom', { computer: folderLabel(parent) }) : null;
  const subtitle = [from, when, size].filter(Boolean).join(' · ');
  return (
    <View style={{ paddingBottom: Spacing.md2 }}>
      <Row title={item.name} subtitle={subtitle} lead={<Emoji name={emojiNameFor({ isDir: item.isDir, name: item.name })} size={28} />} />
      {/* Under the text column: 16 side, 40 picture, 16 gap. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, paddingLeft: 72, paddingRight: Spacing.md }}>
        <Button size="s" kind="outlined" label={t('restoreButton')} onPress={onRestore} />
        <Button size="s" kind="outlined" destructive label={t('deleteForeverButton')} onPress={onDelete} />
      </View>
    </View>
  );
}
