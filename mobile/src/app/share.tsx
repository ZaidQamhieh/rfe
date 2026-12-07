import { useRouter } from 'expo-router';
import { useShareIntentContext } from 'expo-share-intent';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';

import type { Host } from '../core/models/host';
import { formatSize } from '../core/format';
import { log } from '../core/log';
import { Button, Emoji, Group, Loading, Pressable, RadioMark, Row, StatePage, Text, useToast } from '../design/components';
import { LumenType } from '../design/lumen';
import { useScheme } from '../design/theme';
import { Spacing } from '../design/tokens';
import { t } from '../i18n';
import { DestinationPicker } from '../features/explorer/DestinationPicker';
import { destinationError } from '../features/explorer/destinationPicker';
import { emojiNameFor } from '../features/explorer/entryEmoji';
import { folderLabel } from '../features/explorer/paths';
import { loadRoots } from '../features/explorer/rootsCache';
import { useConflictPrompt } from '../features/explorer/useConflictPrompt';
import { useHosts } from '../features/hosts/useHosts';
import { useHostOffline } from '../features/hosts/useHostStatus';
import { useFileCapabilities } from '../features/explorer/useFileCapabilities';
import { can } from '../core/api/models';
import { humanizeError } from '../core/humanizeError';
import { discardShareCopies } from '../features/share/shareCopies';
import { sharedFiles } from '../features/share/shareLogic';
import { enqueueUploads, PartialUploadError } from '../features/transfers/enqueueUploads';
import { cleanUploadName, planUploads, type Resolution } from '../features/transfers/uploadPlan';
import { clientForHost, keyValue } from '../services';

/** Files shared from another app: pick a paired computer and a folder, then upload with the usual name-clash prompt. */
export default function Share() {
  const router = useRouter();
  const c = useScheme();
  const toast = useToast();
  const askConflict = useConflictPrompt();
  const { shareIntent, resetShareIntent } = useShareIntentContext();
  const hosts = useHosts();
  const files = useMemo(() => sharedFiles(shareIntent.files), [shareIntent.files]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ host: Host; start: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Why the last send did not start; stays on screen until another folder is chosen. */
  const [failure, setFailure] = useState<string | null>(null);
  /** Uris of shared files already queued (or lost) in an earlier, partly failed send, so a new send does not queue them twice. */
  const handled = useRef(new Set<string>());

  const host = hosts?.find((h) => h.id === chosen) ?? (hosts?.length === 1 ? hosts[0] : null);

  /** Files the phone received but could not copy, so they are not in the list. */
  const unreadable = (shareIntent.files?.length ?? 0) - files.length;

  function close() {
    // Not while sending: the upload is still taking the copies.
    if (!busy) discardShareCopies(files);
    resetShareIntent();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  async function choose(h: Host) {
    setFailure(null);
    const roots = await loadRoots(keyValue, h.id).catch((e) => {
      log.warn('share roots', e);
      return null;
    });
    setPicking({ host: h, start: roots?.roots[0] ?? '/' });
  }

  async function send(h: Host, dest: string) {
    setPicking(null);
    setBusy(true);
    try {
      let resolution: Resolution = 'skip';
      const pending = files.filter((f) => !handled.current.has(f.uri));
      const colliding = await collidingNames(h, dest, pending.map((f) => cleanUploadName(f.name)));
      if (colliding.size > 0) {
        const res = await askConflict(colliding.size, pending.length, dest);
        if (res === 'cancel') return;
        resolution = res;
      }
      const items = planUploads(pending, colliding, resolution);
      if (items.length === 0) {
        toast.info(t('uploadAllExist', { folder: folderLabel(dest) }));
        return;
      }
      let queued: number;
      try {
        queued = await enqueueUploads(h, dest, items);
      } catch (e) {
        if (!(e instanceof PartialUploadError)) throw e;
        // Some files are already on their way: a second send must queue only the others.
        for (const i of items) if (!e.remaining.includes(i)) handled.current.add(i.source.uri);
        toast.error(t('operationFailed', { operation: t('uploadFileTooltip'), error: humanizeError(e.failure) }));
        if (e.remaining.length === 0) {
          resetShareIntent();
          router.replace('/transfers');
        }
        return;
      }
      // Skipped name clashes leave their copies behind.
      discardShareCopies(files);
      toast.success(queued === 1 ? t('uploadingFile', { name: items[0].targetName }) : t('uploadingNFiles', { count: queued }));
      resetShareIntent();
      router.replace('/transfers');
    } catch (e) {
      setFailure(t('operationFailed', { operation: t('uploadFileTooltip'), error: destinationError(e) }));
    } finally {
      setBusy(false);
    }
  }

  if (hosts === undefined) return <Loading />;
  if (files.length === 0 || hosts.length === 0) {
    const noFiles = files.length === 0;
    return (
      <View style={{ flex: 1, backgroundColor: c.surface }}>
        <StatePage
          icon={<Emoji name={noFiles ? 'inbox_tray' : 'monitor'} size={40} />}
          title={noFiles ? t('shareNothingTitle') : t('shareNoComputerTitle')}
          line={!noFiles ? t('sharePairFirstBody') : unreadable > 0 ? t('shareUnreadable', { count: unreadable }) : t('shareNothingBody')}
        >
          {noFiles ? null : <Button size="lg" label={t('giAddComputer')} onPress={() => router.push('/pair')} />}
          <Button kind="text" label={t('cancelButton')} onPress={close} />
        </StatePage>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <ScrollView contentContainerStyle={{ paddingBottom: Spacing.md }}>
        {unreadable > 0 && (
          <Text accessibilityRole="alert" style={[LumenType.note, { textAlign: 'center', paddingHorizontal: Spacing.xl, paddingTop: Spacing.sm }]} color={c.error}>
            {t('shareUnreadable', { count: unreadable })}
          </Text>
        )}
        <Group title={t('shareFilesSection', { count: files.length })}>
          {files.map((f, i) => (
            <Row key={`${f.uri}${i}`} lead={<Emoji name={emojiNameFor({ isDir: false, name: f.name })} size={28} />} title={f.name} subtitle={f.size !== undefined ? formatSize(f.size) : undefined} />
          ))}
        </Group>
        <Group title={t('shareToComputerSection')}>
          {hosts.map((h) => (
            <ComputerChoice key={h.id} host={h} selected={h.id === host?.id} onPress={() => setChosen(h.id)} />
          ))}
        </Group>
      </ScrollView>
      <View style={{ padding: Spacing.md, gap: Spacing.sm }}>
        {failure !== null && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ textAlign: 'center' }} color={c.error}>
            {failure}
          </Text>
        )}
        {host ? <ChooseFolderButton key={host.id} host={host} busy={busy} onPress={() => void choose(host)} /> : <Button size="lg" label={t('shareChooseComputerFirst')} disabled onPress={() => {}} />}
        <Button kind="text" label={t('cancelButton')} onPress={close} />
      </View>
      {picking && (
        <DestinationPicker visible host={picking.host} startPath={picking.start} title={t('shareChooseFolderTitle')} confirmLabel={t('shareUploadHere')} onPick={(dir) => void send(picking.host, dir)} onClose={() => setPicking(null)} />
      )}
    </View>
  );
}

/** One computer to send to: whether it answers, and a radio mark on the chosen one. */
function ComputerChoice({ host, selected, onPress }: { host: Host; selected: boolean; onPress: () => void }) {
  const { offline, status } = useHostOffline(host);
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityLabel={host.label} accessibilityState={{ selected, checked: selected }} pressedScale={1}>
      <Row lead={<Emoji name="monitor" size={28} off={offline} />} title={host.label} subtitle={offline ? status : t('onlineStatus')} trailing={<RadioMark selected={selected} />} />
    </Pressable>
  );
}

/** Sharing into a computer needs it now, so the button is grayed, with the reason, while it is offline. */
function ChooseFolderButton({ host, busy, onPress }: { host: Host; busy: boolean; onPress: () => void }) {
  const c = useScheme();
  const { offline, reason: offlineReason } = useHostOffline(host);
  const refused = !can(useFileCapabilities(host), 'upload');
  const reason = offlineReason ?? (refused ? t('shareNoUpload') : null);
  return (
    <>
      {reason !== null && (
        <Text style={{ textAlign: 'center' }} color={c.wait}>
          {reason}
        </Text>
      )}
      <Button size="lg" label={t('shareChooseFolder', { host: host.label })} disabled={offline || refused} busy={busy} onPress={onPress} />
    </>
  );
}

async function collidingNames(host: Host, dest: string, names: string[]): Promise<Set<string>> {
  const client = await clientForHost(host);
  const existing = new Set<string>();
  let cursor: string | undefined;
  do {
    const l = await client.list(dest, { cursor });
    // Case-insensitive: a Windows or macOS host treats Photo.JPG and photo.jpg as one file; asking too often is safe (audit F-129).
    for (const e of l.entries) existing.add(e.name.toLowerCase());
    cursor = l.nextCursor ?? undefined;
  } while (cursor);
  return new Set(names.filter((n) => existing.has(n.toLowerCase())));
}
