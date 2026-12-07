import { ArrowDown, ArrowUp, Check } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Entry } from '../../core/api/models';
import { humanizeError } from '../../core/humanizeError';
import type { Host } from '../../core/models/host';
import { Button, Chip, EmptyState, Emoji, GroupedCard, Loading, Row, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { isEntryHidden } from '../../core/visibility';
import { useResolvedVisibility } from '../../state/settings';
import { emojiNameFor } from '../explorer/entryEmoji';
import { folderLabel } from '../explorer/paths';
import { useHostOffline } from '../hosts/useHostStatus';
import { destinationStart, startRelayCopy } from '../transfers/relayCopy';
import { copyRoute, paneOrder, paneUp, relayable } from './dualLogic';

type PaneState = { host: Host; top: string; path: string; entries: Entry[]; loading: boolean; error: string | null; selected: Set<string> };

/** One folder browser: files and folders of a computer, tap a folder to open it, tap a file to select it. */
function usePane(initial: Host) {
  const [p, setP] = useState<PaneState>({ host: initial, top: '', path: '', entries: [], loading: true, error: null, selected: new Set() });
  const open = useCallback(async (host: Host, path: string, top: string) => {
    setP((s) => ({ ...s, host, top, path, loading: true, error: null, selected: new Set() }));
    try {
      const listing = await (await clientForHost(host)).list(path);
      setP((s) => (s.host.id === host.id && s.path === path ? { ...s, entries: paneOrder(listing.entries), loading: false } : s));
    } catch (e) {
      setP((s) => (s.host.id === host.id && s.path === path ? { ...s, entries: [], loading: false, error: humanizeError(e) } : s));
    }
  }, []);
  const switchHost = useCallback(
    async (host: Host) => {
      try {
        const start = await destinationStart(host);
        await open(host, start, start);
      } catch (e) {
        setP((s) => ({ ...s, host, loading: false, error: humanizeError(e) }));
      }
    },
    [open],
  );
  const toggle = (path: string) =>
    setP((s) => {
      const next = new Set(s.selected);
      if (!next.delete(path)) next.add(path);
      return { ...s, selected: next };
    });
  const clear = () => setP((s) => ({ ...s, selected: new Set() }));
  return { p, open, switchHost, toggle, clear };
}

/** Two folders side by side, on one computer or two: pick files on one side and copy them into the folder open on the other. */
export function DualPaneScreen({ hosts }: { hosts: Host[] }) {
  const c = useScheme();
  const toast = useToast();
  const dialogs = useDialogs();
  const insets = useSafeAreaInsets();
  const left = usePane(hosts[0]);
  const rightHost = hosts[1] ?? hosts[0];
  const right = usePane(rightHost);
  const [busy, setBusy] = useState(false);
  const leftPc = useHostOffline(left.p.host);
  const rightPc = useHostOffline(right.p.host);
  const leftVis = useResolvedVisibility(left.p.host.id);
  const rightVis = useResolvedVisibility(right.p.host.id);
  // A copy needs both computers now.
  const pcOff = leftPc.offline || rightPc.offline;
  const { switchHost: leftInit } = left;
  const { switchHost: rightInit } = right;
  useEffect(() => {
    void leftInit(hosts[0]);
    void rightInit(rightHost);
  }, [hosts, rightHost, leftInit, rightInit]);

  async function copy(from: ReturnType<typeof usePane>, to: ReturnType<typeof usePane>) {
    const src = from.p;
    const dst = to.p;
    const paths = [...src.selected];
    if (paths.length === 0 || busy) return;
    setBusy(true);
    try {
      if (copyRoute(src.host.id, dst.host.id)) {
        const r = await (await clientForHost(src.host)).copy(paths, dst.path);
        if (r.failed.length > 0) toast.error(t('dualCopyFailed', { count: r.failed.length }));
        else toast.success(t('dualCopied', { count: paths.length }));
        await to.open(dst.host, dst.path, dst.top);
      } else if (relayable(src.entries, src.selected)) {
        const n = await startRelayCopy(src.host, paths, dst.host, dst.path);
        toast.success(t('relayCopyQueued', { count: n, name: dst.host.label }));
      } else {
        // Blocked: say why, and keep the selection unless the person wants to pick again.
        const again = await dialogs.confirm({ title: t('dualSelectFilesTitle'), description: t('dualSelectFilesBody'), confirmLabel: t('dualPickFiles'), cancelLabel: t('cancelButton') });
        if (!again) return;
      }
      from.clear();
    } catch (e) {
      toast.error(humanizeError(e));
    } finally {
      setBusy(false);
    }
  }

  const pane = (me: ReturnType<typeof usePane>) => {
    const s = me.p;
    const vis = me === left ? leftVis : rightVis;
    const up = paneUp(s.path, s.top);
    return (
      <View style={{ flex: 1 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: Spacing.sm, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm }}>
          {hosts.map((h) => (
            <Chip key={h.id} label={h.label} selected={h.id === s.host.id} onPress={() => void me.switchHost(h)} />
          ))}
        </ScrollView>
        {s.path ? (
          <Text numberOfLines={1} ellipsizeMode="middle" muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingVertical: Spacing.xs }]}>
            {t('dualPaneAt', { computer: s.host.label, folder: folderLabel(s.path) })}
          </Text>
        ) : <View style={{ height: Spacing.xs }} />}
        <GroupedCard padded={false} style={{ flex: 1, marginHorizontal: Spacing.md }}>
          {s.loading ? (
            <Loading />
          ) : s.error ? (
            <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', gap: Spacing.md2, padding: Spacing.md }}>
              <Text accessibilityRole="alert" style={[LumenType.note, { textAlign: 'center' }]}>{s.error}</Text>
              <Button kind="neutral" label={t('retryButton')} onPress={() => void me.open(s.host, s.path, s.top)} />
            </ScrollView>
          ) : (
            <FlatList
              data={s.entries.filter((e) => !isEntryHidden(e, vis))}
              keyExtractor={(e) => e.path}
              ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: c.rule }} />}
              ListHeaderComponent={up ? <Row density="compact" lead={<ArrowUp size={20} color={c.onSurfaceVariant} />} title={t('dualUp')} onPress={() => void me.open(s.host, up, s.top)} /> : null}
              ListEmptyComponent={<EmptyState message={t('emptyFolderMessage')} />}
              renderItem={({ item }) => (
                <Row
                  density="compact"
                  selected={s.selected.has(item.path)}
                  lead={<Emoji name={emojiNameFor(item)} size={28} />}
                  title={item.name}
                  trailing={s.selected.has(item.path) ? <Check size={20} color={c.onSurface} /> : undefined}
                  onPress={() => (item.isDir ? void me.open(s.host, item.path, s.top) : me.toggle(item.path))}
                  onLongPress={() => me.toggle(item.path)}
                />
              )}
            />
          )}
        </GroupedCard>
      </View>
    );
  };

  const copyButton = (from: ReturnType<typeof usePane>, to: ReturnType<typeof usePane>, down: boolean) =>
    from.p.selected.size === 0 ? null : (
      <Button
        size="lg"
        label={t(down ? 'dualCopyDown' : 'dualCopyUp', { count: from.p.selected.size })}
        disabled={pcOff || busy || to.p.loading || to.p.path === ''}
        renderIcon={(k) => (down ? <ArrowDown size={18} color={k} /> : <ArrowUp size={18} color={k} />)}
        onPress={() => void copy(from, to)}
      />
    );
  const nothingPicked = left.p.selected.size === 0 && right.p.selected.size === 0;

  return (
    <View style={{ flex: 1, backgroundColor: c.surface, paddingBottom: insets.bottom }}>
      {pane(left)}
      {pane(right)}
      <View style={{ padding: Spacing.md, gap: Spacing.sm }}>
        {nothingPicked ? <Button size="lg" label={t('dualPickFiles')} disabled onPress={() => {}} /> : null}
        {copyButton(left, right, true)}
        {copyButton(right, left, false)}
      </View>
    </View>
  );
}
