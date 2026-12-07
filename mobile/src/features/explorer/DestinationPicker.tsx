import { ChevronRight, FolderPlus } from 'lucide-react-native';
import { useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useStore } from 'zustand';

import type { Host } from '../../core/models/host';
import { BottomSheet, Button, Emoji, EmptyState, ErrorRetry, GroupedCard, ListingSkeleton, Pressable, SheetHead, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { useResolvedVisibility } from '../../state/settings';
import { can } from '../../core/api/models';
import { useFileCapabilities } from './useFileCapabilities';
import { useHostOffline } from '../hosts/useHostStatus';
import { BreadcrumbBar } from './Breadcrumb';
import { createDestinationPicker, destinationError, pickerPath } from './destinationPicker';

/**
 * Folder browser sheet for choosing where Move/Copy/Save goes, limited to the computer's shared folders. `onPick` gets the
 * current directory; the confirm button stays disabled while that folder failed to load or is `originPath`, when one is
 * given (moving or copying into the same folder is a no-op).
 */
export function DestinationPicker({ visible, host, originPath, startPath, title, confirmLabel, onPick, onClose }: { visible: boolean; host: Host; originPath?: string; /** Folder the browser opens in. */ startPath: string; title: string; confirmLabel: string; onPick: (dir: string) => void; onClose: () => void }) {
  const c = useScheme();
  const toast = useToast();
  const dialogs = useDialogs();
  const vis = useResolvedVisibility(host.id);
  const picker = useMemo(
    () => createDestinationPicker({ hostId: host.id, startPath, getClient: () => clientForHost(host), roots: async () => (await (await clientForHost(host)).status()).roots, visibility: () => vis, humanize: destinationError }),
    [host, startPath, vis],
  );
  const state = useStore(picker);
  const { offline, reason } = useHostOffline(host);
  const canCreate = can(useFileCapabilities(host), 'modify');
  /** A folder name that was typed but not created, offered again by the next prompt. */
  const draft = useRef('');

  useEffect(() => {
    if (visible) void picker.load();
  }, [visible, picker]);

  async function newFolder() {
    const name = await dialogs.prompt({ title: t('newFolderButton'), placeholder: t('nameHint'), initialValue: draft.current, confirmLabel: t('createButton') });
    if (!name) return;
    draft.current = name;
    try {
      await picker.createFolder(name);
      draft.current = '';
      toast.success(t('createdName', { name }));
    } catch (e) {
      toast.error(t('createFailed', { name, error: destinationError(e) }));
    }
  }

  const here = pickerPath(state);
  let body: React.ReactNode;
  if (state.loading && state.folders.length === 0) body = <ListingSkeleton rows={5} />;
  else if (state.error && state.folders.length === 0) body = <ErrorRetry message={state.error} onRetry={() => void picker.load()} />;
  else if (state.folders.length === 0) body = <EmptyState message={t('emptyFolderMessage')} />;
  else {
    // The sheet shares the card colour, so the card needs its outline to show.
    body = (
      <View style={{ flex: 1, paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
      <GroupedCard padded={false} style={{ flexShrink: 1 }}>
      <FlatList
        data={state.folders}
        ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: c.rule }} />}
        keyExtractor={(f) => f.path}
        onEndReached={() => void picker.loadMore()}
        onEndReachedThreshold={0.6}
        ListFooterComponent={state.loadingMore ? <ActivityIndicator style={{ padding: Spacing.lg }} /> : null}
        renderItem={({ item }) => (
          <Pressable onPress={() => picker.navigate(item.path)} accessibilityLabel={item.name}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 56, paddingHorizontal: 18, paddingVertical: 6 }}>
              <Emoji name="folder" size={28} />
              <Text numberOfLines={1} style={[LumenType.name, { flex: 1 }]}>{item.name}</Text>
              <ChevronRight size={18} color={c.onSurfaceVariant} />
            </View>
          </Pressable>
        )}
      />
      </GroupedCard>
      </View>
    );
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} maxHeight="90%">
      <View style={{ height: 560, maxHeight: '100%' }}>
        <SheetHead title={title} subtitle={originPath} />
        <View style={{ paddingHorizontal: 18, height: 48 }}>
          {state.rootsKnown && <BreadcrumbBar pathStack={state.pathStack} onNavigateTo={picker.navigateTo} />}
        </View>
        <View style={{ flex: 1 }}>{body}</View>
        <View style={{ padding: 18, gap: 10 }}>
          {reason !== null && <Text style={LumenType.caption} color={c.wait}>{reason}</Text>}
          {canCreate && <Button size="lg" kind="neutral" disabled={offline} label={t('newFolderButton')} renderIcon={(k) => <FolderPlus size={20} color={k} />} onPress={newFolder} />}
          <Button size="lg" label={confirmLabel} disabled={offline || !state.rootsKnown || state.error !== null || here === originPath} onPress={() => onPick(here)} />
        </View>
      </View>
    </BottomSheet>
  );
}
