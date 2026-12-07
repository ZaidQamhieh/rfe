import { useFocusEffect, useRouter } from 'expo-router';
import { FolderOpen, MoreVertical, RotateCw, Trash2 } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';

import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { hostDisplayName, type Host } from '../../core/models/host';
import { transfers, type TransferRecord } from '../../core/native';
import { connectivityOf, reachabilityStore, type HostSnapshot } from '../../core/reachability';
import { AppBarIconButton, Button, DuoIcon, Text, useDialogs, useToast } from '../../design/components';
import { CardRow } from '../../design/components/Card';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { hostStore } from '../../services';
import { hasAutoRetryLeft, restartAutoRetry } from './useAutoRetry';
import { NameClashRow } from './NameClashRow';
import { PendingChangesSection } from './PendingChangesSection';
import { pendingChanges } from './pendingStore';
import { SpeedTracker } from './speedTracker';
import { BackupSummaryRow, FinishedRow, MovingRow } from './TransferRows';
import { TransfersHero } from './TransfersHero';
import { forgetTransfers } from './forgetTransfers';
import { applyTransferUpdate, isWaitingForComputer, markRetrying, mergeSnapshot, retryableFailures } from './transferLogic';
import { sectionTransfers, splitAwaitingComputer, splitBackupDone } from './transferSections';

type Tone = 'wait' | 'stop' | 'plain';
const TOP_BAR = 56;
const ICON_BUTTON = 48;
const LABEL_INSET = Spacing.md + Spacing.md;

type Section = 'waiting' | 'moving' | 'awaiting' | 'failed' | 'done';
type Item =
  | { kind: 'head'; key: string; title: string; tone: Tone; clear?: TransferRecord[]; retry?: TransferRecord[] }
  | { kind: 'row'; key: string; section: Section; r: TransferRecord; index: number; count: number }
  | { kind: 'backup'; key: string; count: number; index: number; of: number };

/** The ids of the computers whose last check got an answer, as one string so a screen redraws only when that set changes. */
const answeringHosts = (all: Readonly<Record<string, HostSnapshot>>) =>
  Object.keys(all)
    .filter((id) => !['unknown', 'offline'].includes(connectivityOf(all[id])))
    .join('\n');

/** A group label over its card; amber when something waits for the owner, red when it failed. */
function SectionHead({ title, tone, trailing }: { title: string; tone: Tone; trailing?: ReactNode }) {
  const c = useScheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 40, paddingTop: Spacing.md2, paddingBottom: Spacing.xs, paddingHorizontal: LABEL_INSET }}>
      <Text accessibilityRole="header" style={[LumenType.groupLabel, { flex: 1 }]} color={tone === 'wait' ? c.wait : tone === 'stop' ? c.stop : c.onSurfaceVariant}>
        {title}
      </Text>
      {trailing}
    </View>
  );
}

/** Nothing moved yet: a short title and one plain sentence (`.empty`). */
function EmptyMoves() {
  return (
    <View style={{ paddingTop: Spacing.md, paddingHorizontal: Spacing.lg }}>
      <Text style={LumenType.rowTitle} accessibilityRole="header">
        {t('trEmptyTitle')}
      </Text>
    </View>
  );
}

/**
 * Every transfer the native engine knows, as flat rows in five groups: waiting for the owner (a name clash, with a
 * this-one-or-that-one compare), moving now, waiting for its computer, couldn't finish, and done. The engine and its
 * queue are untouched.
 */
export function TransfersScreen() {
  const router = useRouter();
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const dialogs = useDialogs();
  const toast = useToast();
  const [items, setItems] = useState<TransferRecord[] | null>(null);
  const [speeds, setSpeeds] = useState<Record<string, number>>({});
  // Null until the first read, so no computer counts as forgotten before the list is known.
  const [hosts, setHosts] = useState<Host[] | null>(null);

  // Read again on every visit: a computer may have been paired or forgotten on another screen meanwhile.
  useFocusEffect(
    useCallback(() => {
      void hostStore.listHosts().then(setHosts).catch(ignoreError('transfers: hosts'));
    }, []),
  );

  useEffect(() => {
    let live = true;
    const tracker = new SpeedTracker();
    // Events can arrive before the list answers: the snapshot must not overwrite them.
    void transfers.list().then((l) => live && setItems((cur) => mergeSnapshot(l, cur))).catch(ignoreError('transfers: list'));
    const off = transfers.subscribe((r) => {
      const speed = tracker.sample(r.id, r.received, r.state === 'RUNNING');
      setSpeeds((cur) => {
        if (speed === null) {
          if (!(r.id in cur)) return cur;
          const { [r.id]: _gone, ...rest } = cur;
          return rest;
        }
        return { ...cur, [r.id]: speed };
      });
      setItems((cur) => applyTransferUpdate(cur, r));
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  /** A Retry the owner taps: the transfer's automatic attempts start again. */
  const retryNow = (id: string) => {
    restartAutoRetry(id);
    setItems((cur) => (cur ? markRetrying(cur, id) : cur));
    // If the engine refuses, show what it really holds instead of a row that only looks queued.
    transfers.resume(id).catch(() => transfers.list().then((l) => setItems(l)).catch(ignoreError('transfers: list')));
  };

  const answering = useStore(reachabilityStore, answeringHosts);
  const sections = useMemo(() => {
    const all = sectionTransfers(items ?? []);
    const up = new Set(answering.split('\n'));
    const paired = (id: string) => hosts === null || hosts.some((h) => h.id === id);
    return { ...all, ...splitAwaitingComputer(all.failed, (r) => paired(r.hostId) && isWaitingForComputer(r, up.has(r.hostId), hasAutoRetryLeft(r.id))) };
  }, [items, answering, hosts]);
  const hasChanges = useStore(pendingChanges.store, (s) => s.changes.length > 0);
  const hostById = useMemo(() => new Map((hosts ?? []).map((h) => [h.id, h])), [hosts]);
  const nameOf = (id: string) => {
    const h = hostById.get(id);
    return h ? hostDisplayName(h) : undefined;
  };

  const forget = async (rs: TransferRecord[]) => {
    const fresh = await forgetTransfers(rs, transfers, (e) => toast.error(humanizeError(e)));
    if (fresh) setItems(fresh);
  };

  const data = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const add = (section: Section, title: string, tone: Tone, rows: TransferRecord[], retry?: TransferRecord[]) => {
      if (rows.length === 0) return;
      out.push({ kind: 'head', key: 'h-' + section, title, tone, retry });
      rows.forEach((r, index) => out.push({ kind: 'row', key: r.id, section, r, index, count: rows.length }));
    };
    add('waiting', t('trWaiting'), 'wait', sections.waiting);
    add('moving', t('trMoving'), 'plain', sections.moving);
    add('awaiting', t('trWaitingGroup'), 'plain', sections.awaiting);
    add('failed', t('trFailed'), 'stop', sections.failed, retryableFailures(sections.failed));
    if (sections.done.length > 0) {
      const finished = splitBackupDone(sections.done);
      out.push({ kind: 'head', key: 'h-done', title: t('trDone'), tone: 'plain', clear: sections.done });
      const lead = finished.backups.length > 0 ? 1 : 0;
      const of = finished.others.length + lead;
      if (lead) out.push({ kind: 'backup', key: 'backup-done', count: finished.backups.length, index: 0, of });
      finished.others.forEach((r, i) => out.push({ kind: 'row', key: r.id, section: 'done', r, index: i + lead, count: of }));
    }
    return out;
  }, [sections]);

  const more = async () => {
    const options: { value: string; label: string; icon: ReactNode }[] = [];
    const retryable = retryableFailures([...sections.awaiting, ...sections.failed]);
    if (retryable.length > 0) options.push({ value: 'retryAll', label: t('retryAllFailed', { count: retryable.length }), icon: <RotateCw size={20} color={c.onSurface} /> });
    if (sections.done.length > 0) options.push({ value: 'clear', label: t('trClearCompleted'), icon: <Trash2 size={20} color={c.onSurface} /> });
    if (sections.failed.length > 0) options.push({ value: 'clearFailed', label: t('trClearFailed'), icon: <Trash2 size={20} color={c.onSurface} /> });
    options.push({ value: 'files', label: t('trOpenFiles'), icon: <FolderOpen size={20} color={c.onSurface} /> });
    const pick = await dialogs.choose({ title: t('trTitle'), options });
    if (pick === 'retryAll') retryable.forEach((r) => retryNow(r.id));
    if (pick === 'clear') void forget(sections.done);
    if (pick === 'clearFailed') void forget(sections.failed);
    if (pick === 'files') router.navigate('/files');
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <View style={{ paddingTop: insets.top, paddingHorizontal: Spacing.xs, flexDirection: 'row', alignItems: 'center', minHeight: TOP_BAR + insets.top }}>
        <View style={{ width: ICON_BUTTON }} />
        <Text style={[LumenType.appbar, { flex: 1, textAlign: 'center' }]} accessibilityRole="header">
          {t('trTitle')}
        </Text>
        <AppBarIconButton label={t('trMore')} onPress={() => void more()}>
          <DuoIcon icon={MoreVertical} size={24} />
        </AppBarIconButton>
      </View>
      {items === null ? null : items.length === 0 && !hasChanges ? (
        <EmptyMoves />
      ) : (
        <FlatList
          data={data}
          keyExtractor={(i) => i.key}
          ListHeaderComponent={
            <>
              {sections.moving.length > 0 ? (
                <TransfersHero moving={sections.moving} unfinished={sections.moving.length + sections.waiting.length + sections.awaiting.length} speeds={speeds} />
              ) : null}
              <PendingChangesSection nameOf={nameOf} />
            </>
          }
          contentContainerStyle={{ paddingBottom: Spacing.lg }}
          renderItem={({ item }) => {
            if (item.kind === 'head') {
              const { clear, retry } = item;
              const action = clear ? (
                <Button kind="text" size="s" label={t('trClear')} onPress={() => void forget(clear)} />
              ) : retry && retry.length > 0 ? (
                <Button kind="text" size="s" label={t('trRetryAll')} onPress={() => retry.forEach((r) => retryNow(r.id))} />
              ) : undefined;
              return <SectionHead title={item.title} tone={item.tone} trailing={action} />;
            }
            if (item.kind === 'backup')
              return (
                <CardRow index={item.index} count={item.of}>
                  <BackupSummaryRow count={item.count} />
                </CardRow>
              );
            const r = item.r;
            return (
              <CardRow index={item.index} count={item.count}>
                {item.section === 'waiting' ? (
                  <NameClashRow r={r} host={hostById.get(r.hostId)} />
                ) : item.section === 'moving' ? (
                  <MovingRow r={r} hostName={nameOf(r.hostId)} speed={speeds[r.id]} />
                ) : (
                  <FinishedRow r={r} awaiting={item.section === 'awaiting'} hostName={nameOf(r.hostId)} onForget={() => void forget([r])} onRetry={() => retryNow(r.id)} />
                )}
              </CardRow>
            );
          }}
        />
      )}
    </View>
  );
}
