import { ArrowDown, ArrowUp, Images, Pause, Play } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, LayoutAnimation, Pressable, View } from 'react-native';

import { formatSize } from '../../core/format';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError, log } from '../../core/log';
import { openFileExternal, openPublicUri, shareFileExternal, sha256File, transfers, type TransferRecord } from '../../core/native';
import { AppBarIconButton, Button, DuoIcon, Emoji, Text, useToast } from '../../design/components';
import { ProgressBar } from '../../design/components/ProgressBar';
import { RetryButton } from '../../design/components/RetryButton';
import { useReducedMotion } from '../../design/components/useReducedMotion';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Motion, Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost, hostStore } from '../../services';
import { emojiNameFor } from '../explorer/entryEmoji';
import { externalMime } from '../preview/externalFiles';
import { cancelTransfer } from './cancelTransfer';
import { isRelayDownload } from './relayPlan';
import { localFileOf } from './resolveClash';
import { etaSeconds, formatEta, formatSpeed } from './speedTracker';
import { copyFailureMessage, finishedWhen, isUpload, savedWhere, transferErrorMessage, transferName, verifyOutcome, type VerifyOutcome } from './transferLogic';
import { movingLine } from './transferSections';

const LEAD = 40;
const ROW_MIN = 64;
const EMOJI = 28;
/** Rows' detail lines up with the text column: padding, lead and gap. */
const DETAIL_INSET = Spacing.md + LEAD + Spacing.md;
/** How often a finished row is drawn again so its "5 minutes ago" text moves on, in ms. */
const AGE_TICK_MS = 20_000;
/** A row that finished this recently arrives with a pop. */
const FRESH_MS = 5_000;

/** The finished photo-backup uploads as one line, "Photo backup: 14 photos", instead of one row per photo. */
export function BackupSummaryRow({ count }: { count: number }) {
  const c = useScheme();
  return (
    <View style={{ minHeight: ROW_MIN, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md }}>
      <View style={{ width: LEAD, height: LEAD, alignItems: 'center', justifyContent: 'center' }}>
        <DuoIcon icon={Images} size={EMOJI} color={c.onSurfaceVariant} />
      </View>
      <Text numberOfLines={1} style={[LumenType.name, { flex: 1 }]}>
        {t('trBackupSummary', { count })}
      </Text>
    </View>
  );
}

/**
 * A card row: a 40 lead, the text column, then whatever sits at the end. With [detail] a tap on the row opens it in
 * place, under the text column.
 */
export function TransferFrame({ r, children, end, detail }: { r: TransferRecord; children: ReactNode; end?: ReactNode; detail?: ReactNode }) {
  const name = transferName(r);
  const still = useReducedMotion();
  const [open, setOpen] = useState(false);
  const toggle = () => {
    if (!still) LayoutAnimation.configureNext(LayoutAnimation.create(Motion.ms, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity));
    setOpen((v) => !v);
  };
  const body = (
    <>
      <View style={{ width: LEAD, height: LEAD, alignItems: 'center', justifyContent: 'center' }}>
        <Emoji name={emojiNameFor({ isDir: false, name })} size={EMOJI} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={LumenType.name}>
          {name}
        </Text>
        {children}
      </View>
    </>
  );
  const main = { flex: 1, minHeight: ROW_MIN, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingLeft: Spacing.md, paddingRight: end ? 0 : Spacing.md } as const;
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {detail ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={toggle} style={main}>
            {body}
          </Pressable>
        ) : (
          <View style={main}>{body}</View>
        )}
        {end ? <View style={{ paddingRight: Spacing.sm }}>{end}</View> : null}
      </View>
      {detail && open ? <View style={{ paddingLeft: DETAIL_INSET, paddingRight: Spacing.md, paddingBottom: Spacing.md2 }}>{detail}</View> : null}
    </View>
  );
}

/** One muted line under a name. */
export function MetaLine({ children, color, lines = 1 }: { children: ReactNode; color?: string; lines?: number }) {
  return (
    <Text muted={!color} color={color} numberOfLines={lines} style={LumenType.meta}>
      {children}
    </Text>
  );
}

/** The status line with its direction arrow. */
function DirectionLine({ up, children, color, lines }: { up: boolean; children: ReactNode; color?: string; lines?: number }) {
  const c = useScheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs }}>
      <View style={{ paddingTop: Spacing.xs }}>
        <DuoIcon icon={up ? ArrowUp : ArrowDown} size={12} color={color ?? c.onSurfaceVariant} />
      </View>
      <View style={{ flex: 1 }}>
        <MetaLine color={color} lines={lines}>
          {children}
        </MetaLine>
      </View>
    </View>
  );
}

const Actions = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, paddingTop: Spacing.sm }}>{children}</View>;

/**
 * A transfer in progress: how much has moved and how fast, a 4px bar (amber while paused) and pause or resume. Opened,
 * it says which computer and how long is left, and can cancel.
 */
export function MovingRow({ r, hostName, speed }: { r: TransferRecord; hostName?: string; speed?: number }) {
  const c = useScheme();
  const paused = r.state === 'PAUSED';
  const running = r.state === 'RUNNING';
  const eta = running && speed !== undefined ? etaSeconds(r.total, r.received, speed) : null;
  const size = r.total > 0 ? t('trOfSize', { done: formatSize(r.received), total: formatSize(r.total) }) : '';
  const state = paused ? t('trPaused') : r.state === 'QUEUED' ? t('trWaitingToStart') : speed !== undefined ? formatSpeed(speed) : '';
  const toggle = paused ? { label: t('trResume'), icon: Play, run: () => transfers.resume(r.id) } : { label: t('trPause'), icon: Pause, run: () => transfers.pause(r.id) };
  return (
    <TransferFrame
      r={r}
      end={
        <AppBarIconButton label={toggle.label} onPress={() => void toggle.run()}>
          <DuoIcon icon={toggle.icon} size={24} color={c.onSurfaceVariant} />
        </AppBarIconButton>
      }
      detail={
        <>
          <MetaLine lines={2}>{[movingLine(r, hostName), eta !== null ? t('trLeft', { eta: formatEta(eta) }) : ''].filter(Boolean).join(' · ')}</MetaLine>
          <Actions>
            <Button size="s" kind="neutral" label={toggle.label} onPress={() => void toggle.run()} />
            <Button size="s" kind="neutral" destructive label={t('trCancel')} onPress={() => void cancelTransfer(r.id, transfers.cancel, ignoreError('transfers: cancel'))} />
          </Actions>
        </>
      }
    >
      <DirectionLine up={isUpload(r)} color={paused ? c.wait : undefined}>
        {[size, state].filter(Boolean).join(' · ')}
      </DirectionLine>
      {r.total > 0 ? <ProgressBar fraction={r.received / r.total} waiting={paused} label={transferName(r)} /> : null}
    </TransferFrame>
  );
}

/**
 * A finished, cancelled, failed or waiting transfer. Retry restarts a failed one. Opened, a row offers what applies to
 * it: open or share a download, check it against the computer's copy, cancel one that waits for its computer, and
 * remove it from the list. A download that stayed in app storage says why, when known.
 */
export function FinishedRow({ r, awaiting, hostName, onForget, onRetry }: { r: TransferRecord; awaiting?: boolean; hostName?: string; onForget: () => void; onRetry: () => void }) {
  const c = useScheme();
  const toast = useToast();
  const still = useReducedMotion();
  const [verified, setVerified] = useState<VerifyOutcome | 'checking' | null>(null);
  // "5 minutes ago" must not stay frozen while the screen is open: draw the row again every 20 s.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), AGE_TICK_MS);
    return () => clearInterval(id);
  }, []);
  const name = transferName(r);
  const up = isUpload(r);
  const failed = r.state === 'FAILED';
  const done = r.state === 'DONE';
  // A relay download has no file of its own to open, share or check (see isRelayDownload).
  const download = done && !up && !isRelayDownload(r);
  const copyProblem = done ? copyFailureMessage(r) : '';

  const [fresh] = useState(() => done && !!r.updatedAt && Date.now() - r.updatedAt < FRESH_MS);
  const arrive = useState(() => new Animated.Value(fresh ? 0 : 1))[0];
  useEffect(() => {
    if (!fresh) return;
    if (still) return arrive.setValue(1);
    Animated.timing(arrive, { toValue: 1, duration: Motion.ms, easing: Easing.inOut(Easing.ease), useNativeDriver: true }).start();
  }, [arrive, fresh, still]);

  /** Passes the file to another app; says so when there is none, or when the file cannot be handed over. */
  const handOff = async (run: (mime: string) => Promise<boolean>) => {
    try {
      if (!(await run(externalMime({ name })))) toast.info(t('trNoApp'));
    } catch (e) {
      log.warn('transfers: hand off', e);
      toast.info(t((e as { code?: string }).code === 'ERR_FILE_GONE' ? 'trFileGone' : 'trHandOffFailed'));
    }
  };
  const open = () => handOff((mime) => (r.publicUri ? openPublicUri(r.publicUri, mime) : openFileExternal(r.destPath, mime)));
  const share = () => handOff((mime) => shareFileExternal(r.destPath, mime));
  const verify = async () => {
    setVerified('checking');
    try {
      const host = (await hostStore.listHosts()).find((h) => h.id === r.hostId);
      if (!host) return setVerified('unavailable');
      const [local, remote] = await Promise.all([sha256File(localFileOf(r)), clientForHost(host).then((cl) => cl.checksum(r.remotePath))]);
      setVerified(verifyOutcome(local, remote));
    } catch {
      // The check is advisory: a network or read failure is shown as "could not check", never as a mismatch.
      setVerified('unavailable');
    }
  };
  const place = hostName ? (up ? t('trTo', { computer: hostName }) : t('trFrom', { computer: hostName })) : '';
  const verdict = verified === 'checking' ? t('verifyChecking') : verified === 'verified' ? t('verifyVerified') : verified === 'mismatch' ? t('verifyMismatch') : verified === 'unavailable' ? t('verifyUnavailable') : '';
  const line = awaiting ? t('trWaitingForComputer') : failed ? transferErrorMessage(r.error, r.direction) : done ? [savedWhere(r), r.total >= 0 ? formatSize(r.total) : ''].filter(Boolean).join(' · ') : t('trCancelled');
  const tone = awaiting ? c.wait : failed ? c.stop : done ? c.go : undefined;
  return (
    <Animated.View style={{ opacity: arrive, transform: [{ scale: arrive.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }}>
      <TransferFrame
        r={r}
        end={failed ? <RetryButton kind="neutral" size="s" label={awaiting ? t('trRetryNow') : t('trRetry')} onRetry={onRetry} /> : undefined}
        detail={
          <>
            <MetaLine lines={2}>{[place, finishedWhen(r)].filter(Boolean).join(' · ') || name}</MetaLine>
            <Actions>
              {download ? <Button size="s" kind="neutral" label={t('trOpen')} onPress={() => void open()} /> : null}
              {download && !r.publicUri ? <Button size="s" kind="neutral" label={t('shareTooltip')} onPress={() => void share()} /> : null}
              {download && verified !== 'checking' ? <Button size="s" kind="neutral" label={t('verifyDownloadButton')} onPress={() => void verify()} /> : null}
              {awaiting ? <Button size="s" kind="neutral" label={t('trCancel')} onPress={() => void cancelTransfer(r.id, transfers.cancel, (e) => toast.error(humanizeError(e)))} /> : null}
              <Button size="s" kind="neutral" destructive label={t('trRemove')} onPress={onForget} />
            </Actions>
          </>
        }
      >
        <DirectionLine up={up} color={tone} lines={failed ? 3 : 2}>
          {verdict ? [line, verdict].join(' · ') : line}
        </DirectionLine>
        {copyProblem ? (
          <MetaLine color={c.wait} lines={3}>
            {copyProblem}
          </MetaLine>
        ) : null}
      </TransferFrame>
    </Animated.View>
  );
}
