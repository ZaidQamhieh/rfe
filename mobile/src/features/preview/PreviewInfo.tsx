import { ChevronDown, ChevronRight, Download, ExternalLink, Share2, Trash2, type LucideIcon } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, View } from 'react-native';

import type { Entry, MediaInfo } from '../../core/api/models';
import { formatSize } from '../../core/format';
import { Button, DuoIcon, Pressable, Text } from '../../design/components';
import { useReducedMotion } from '../../design/components/useReducedMotion';
import { LumenType } from '../../design/lumen';
import { ON_DARK } from '../../design/overlayPalette';
import { useScheme } from '../../design/theme';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import type { Host } from '../../core/models/host';
import { factRows, type FactRow } from './previewFacts';
import { Motion, Radii, Spacing } from '../../design/tokens';

/** Width of the label column in the info block (`.facts`: 96 px labels, 12 px gap). */
const FACT_LABEL_WIDTH = 96;

/**
 * Photo or video details (taken, dimensions, length) for [entry], fetched once when [enabled] and never retried (the request is aborted when the view goes away): a file
 * that does not carry them, or an agent that is not reachable, simply leaves the info block with fewer rows.
 */
function useMediaInfo(host: Host, entry: Entry, enabled: boolean): MediaInfo | undefined {
  const [info, setInfo] = useState<{ path: string; value: MediaInfo } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    clientForHost(host)
      .then((client) => client.mediaInfo(entry.path, abort.signal))
      .then((value) => !abort.signal.aborted && setInfo({ path: entry.path, value }))
      .catch(() => undefined);
    return () => abort.abort();
  }, [host, entry.path, enabled]);
  return info?.path === entry.path ? info.value : undefined;
}

/** The info block (`.facts`): a muted label column and a value column, one line per row; draws nothing when there are no rows. */
export function FactsList({ rows, onDark = false }: { rows: FactRow[]; onDark?: boolean }) {
  const c = useScheme();
  if (rows.length === 0) return null;
  return (
    <View style={{ paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, gap: 6 }} accessibilityRole="summary">
      {rows.map((r) => (
        <View key={r.labelKey} style={{ flexDirection: 'row', gap: Spacing.md2 }}>
          <Text style={[LumenType.name, { width: FACT_LABEL_WIDTH, fontSize: 15, lineHeight: 22 }]} color={onDark ? ON_DARK.inkDim : c.onSurfaceVariant}>{t(r.labelKey)}</Text>
          <Text style={[LumenType.name, { flex: 1, fontSize: 15, lineHeight: 22 }]} color={onDark ? ON_DARK.ink : c.onSurface}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}

/** Info block for a preview: size and modified for any file, plus taken, dimensions and length for a photo or video once they load. */
export function PreviewFacts({ host, entry, media, onDark = false }: { host: Host; entry: Entry; media: boolean; onDark?: boolean }) {
  const info = useMediaInfo(host, entry, media);
  return <FactsList rows={factRows(entry, info)} onDark={onDark} />;
}

/** "Technical details", closed until tapped: the file's location on the computer, kept off the main view. */
export function TechnicalDetails({ path }: { path: string }) {
  const c = useScheme();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityLabel={t('previewTechnicalDetails')} accessibilityState={{ expanded: open }}>
        <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.md }}>
          <Chevron size={18} color={c.onSurfaceVariant} />
          <Text style={LumenType.sectionLabel} muted>{t('previewTechnicalDetails')}</Text>
        </View>
      </Pressable>
      {open ? (
        <View style={{ paddingHorizontal: Spacing.md, paddingBottom: Spacing.sm, gap: 2 }}>
          <Text style={LumenType.meta} muted>{t('previewTechnicalLocation')}</Text>
          <Text selectable style={LumenType.meta}>{path}</Text>
        </View>
      ) : null}
    </View>
  );
}

type ActionSpec = { key: string; label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean };

/**
 * The sheet's action row: Share, Open with and Delete as round icon buttons, then a wide Save. Actions the device may not
 * do are left out by the caller (pass `undefined`); the ones that need the file's bytes are gray while there are none.
 */
export function PreviewActions({ onShare, onSave, onOpen, onDelete, bytesBlocked = false }: { onShare?: () => void; onSave?: () => void; onOpen?: () => void; onDelete?: () => void; bytesBlocked?: boolean }) {
  const c = useScheme();
  const circles: ActionSpec[] = [
    ...(onShare ? [{ key: 'share', label: t('previewActionShare'), icon: Share2, onPress: onShare, disabled: bytesBlocked }] : []),
    ...(onOpen ? [{ key: 'open', label: t('previewActionOpen'), icon: ExternalLink, onPress: onOpen, disabled: bytesBlocked }] : []),
    ...(onDelete ? [{ key: 'delete', label: t('deleteButton'), icon: Trash2, onPress: onDelete }] : []),
  ];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm }}>
      {circles.map((a) => (
        <Pressable key={a.key} onPress={a.onPress} disabled={a.disabled} accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: !!a.disabled }} style={{ opacity: a.disabled ? 0.4 : 1 }}>
          <View style={{ width: 48, height: 48, borderRadius: Radii.stadium, borderWidth: 1, borderColor: c.rule2, alignItems: 'center', justifyContent: 'center' }}>
            <DuoIcon icon={a.icon} size={20} color={c.onSurface} />
          </View>
        </Pressable>
      ))}
      {onSave ? (
        <Pressable onPress={onSave} disabled={bytesBlocked} accessibilityRole="button" accessibilityLabel={t('previewActionSave')} accessibilityState={{ disabled: bytesBlocked }} style={{ flex: 1, marginLeft: Spacing.xs, opacity: bytesBlocked ? 0.4 : 1 }}>
          <View style={{ height: 52, borderRadius: Radii.stadium, backgroundColor: c.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm }}>
            <DuoIcon icon={Download} size={18} color={c.onPrimary} />
            <Text style={LumenType.pill} color={c.onPrimary}>{t('saveButton')}</Text>
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

type SheetProps = {
  host: Host;
  entry: Entry;
  /** "3 of 12" when there are neighbours. */
  position?: string;
  media: boolean;
  bottomInset: number;
  /** Set while Delete is being confirmed: the sheet asks, so nothing covers the picture. */
  confirm?: { onCancel: () => void; onTrash: () => void; onForever: () => void };
  /** Only a picture may run under the sheet's rounded top; text and player controls must not. */
  overlap?: boolean;
  children: ReactNode;
};

/** The peeking sheet under a preview: grabber, name and size (tap for details), then the actions. */
export function PreviewSheet({ host, entry, position, media, overlap, bottomInset, confirm, children }: SheetProps) {
  const c = useScheme();
  const still = useReducedMotion();
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [rise] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(rise, { toValue: 1, duration: still ? 0 : Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: true }).start();
  }, [rise, still]);
  const details = detailsFor === entry.path;
  const subtitle = [entry.isDir ? '' : formatSize(entry.size), position].filter(Boolean).join(' · ');
  return (
    <Animated.View style={{ marginTop: overlap ? -Spacing.lg : 0, backgroundColor: c.surfaceContainerLowest, borderTopLeftRadius: Radii.card, borderTopRightRadius: Radii.card, elevation: 8, paddingTop: Spacing.md2, paddingHorizontal: Spacing.md3, paddingBottom: Spacing.md + bottomInset, gap: Spacing.md2, transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [240, 0] }) }] }}>
      <View style={{ width: 40, height: 4, borderRadius: Radii.stadium, backgroundColor: c.rule2, alignSelf: 'center' }} />
      {confirm ? (
        <>
          <Text style={LumenType.title}>{t('previewDeleteQuestion', { name: entry.name })}</Text>
          <Text style={LumenType.note} muted>{t('previewDeleteFrom', { host: host.label })}</Text>
          <View style={{ flexDirection: 'row', gap: Spacing.sm }}>
            <Button kind="outlined" label={t('cancelButton')} onPress={confirm.onCancel} style={{ flex: 1 }} />
            <Button label={t('moveToTrashButton')} onPress={confirm.onTrash} style={{ flex: 1 }} />
          </View>
          <Button kind="text" label={t('deleteForeverButton')} onPress={confirm.onForever} />
        </>
      ) : (
        <>
          <Pressable onPress={() => setDetailsFor(details ? null : entry.path)} accessibilityRole="button" accessibilityLabel={`${entry.name}. ${t('detailsButton')}`} accessibilityState={{ expanded: details }} pressedScale={1}>
            <View style={{ minHeight: 48, justifyContent: 'center' }}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={LumenType.rowTitle}>{entry.name}</Text>
              {subtitle ? <Text numberOfLines={1} style={LumenType.meta} muted>{subtitle}</Text> : null}
            </View>
          </Pressable>
          {details ? <PreviewFacts host={host} entry={entry} media={media} /> : null}
          {children}
        </>
      )}
    </Animated.View>
  );
}
