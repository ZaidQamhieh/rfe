import { Archive, ArrowLeft, Columns2, CloudOff, Copy, Download, EllipsisVertical, FilePlus, FileUp, Pin, Scissors, Search, ShieldCheck, SlidersHorizontal, Star, Terminal, Trash2, X, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Animated, Easing, Modal, Pressable as RNPressable, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { can, type FileCapability } from '../../core/api/models';
import { formatSize } from '../../core/format';
import { ActionListCard, ActionListTile, BottomSheet, Button, DuoIcon, Emoji, Pressable, SheetHead, SheetScroll, StatePill, Text, type EmojiName } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useNavHidden } from '../../design/components/BottomNav';
import { useScheme } from '../../design/theme';
import { useReducedMotion } from '../../design/components/useReducedMotion';
import { FontFamily, Motion, Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';

export type OverflowAction = 'dual' | 'newItem' | 'toggleFavorite' | 'commandPalette' | 'viewOptions' | 'favorites' | 'transfers' | 'trash' | 'pinOffline';

/** The connection pill in a folder's top bar: Offline (warn) or Connected (safe). */
export function ConnectionPill({ offline }: { offline?: boolean }) {
  return offline ? <StatePill label={t('offlineStatus')} tone="warn" icon={CloudOff} /> : <StatePill label={t('stateConnected')} tone="safe" icon={ShieldCheck} />;
}

/** Mockup `.ib`: a 48x48 icon button. */
function BarButton({ label, onPress, children, disabled = false }: { label: string; onPress: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityState={{ disabled }} pressedScale={0.92} accessibilityLabel={label} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1 }}>
      {children}
    </Pressable>
  );
}

/**
 * Mockup `.bar` for a folder: a back arrow (when there is somewhere to go back to), the folder name at 20/28 weight 500
 * cut in the middle, then search and the "more" button that opens the actions sheet. Sits under the status bar.
 */
export function BrowseHeader({
  title, onBack, backLabel, isFav, isCurrentFolderPinned, canPin = true, canCreate, onSearch, searchDisabled = false, onOverflow,
}: {
  title: string; onBack?: () => void; backLabel?: string; isFav: boolean; isCurrentFolderPinned: boolean; /** Pinning downloads the folder; unpinning is always possible. */ canPin?: boolean; canCreate: boolean; onSearch: () => void; /** Search runs on the computer, so it is gray while that is offline (Home hides it). */ searchDisabled?: boolean; onOverflow: (a: OverflowAction) => void;
}) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);
  const pick = (a: OverflowAction) => () => onOverflow(a);
  const items: { key: OverflowAction; label: string; icon: LucideIcon; onPress: () => void }[] = [
    ...(canCreate ? [{ key: 'newItem' as const, label: t('newButton'), icon: FilePlus, onPress: pick('newItem') }] : []),
    { key: 'toggleFavorite', label: isFav ? t('removeFavoriteTooltip') : t('favoriteFolderTooltip'), icon: Star, onPress: pick('toggleFavorite') },
    { key: 'commandPalette', label: t('commandPaletteTitle'), icon: Terminal, onPress: pick('commandPalette') },
    { key: 'viewOptions', label: t('viewOptionsTitle'), icon: SlidersHorizontal, onPress: pick('viewOptions') },
    { key: 'favorites', label: t('favoritesTitle'), icon: Star, onPress: pick('favorites') },
    { key: 'transfers', label: t('transfersMenuItem'), icon: FileUp, onPress: pick('transfers') },
    { key: 'dual', label: t('dualMenuItem'), icon: Columns2, onPress: pick('dual') },
    { key: 'trash', label: t('trashTitle'), icon: Trash2, onPress: pick('trash') },
    ...(canPin || isCurrentFolderPinned ? [{ key: 'pinOffline' as const, label: isCurrentFolderPinned ? t('unpinOfflineAction') : t('pinOfflineAction'), icon: Pin, onPress: pick('pinOffline') }] : []),
  ];
  return (
    <View style={{ paddingTop: insets.top, backgroundColor: c.surface }}>
      <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.xs }}>
        {onBack ? (
          <BarButton label={backLabel ?? t('folderBackTooltip')} onPress={onBack}>
            <DuoIcon icon={ArrowLeft} />
          </BarButton>
        ) : null}
        <Text numberOfLines={1} ellipsizeMode="middle" style={[LumenType.appbar, { flex: 1, minWidth: 0, paddingLeft: onBack ? 4 : 12 }]}>
          {title}
        </Text>
        <BarButton label={t('searchTooltip')} onPress={onSearch} disabled={searchDisabled}>
          <DuoIcon icon={Search} />
        </BarButton>
        <BarButton label={t('moreTooltip')} onPress={() => setMenuOpen(true)}>
          <DuoIcon icon={EllipsisVertical} />
        </BarButton>
      </View>
      <BottomSheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        <SheetHead title={t('moreTooltip')} />
        <SheetScroll>
          <View style={{ paddingHorizontal: 18, paddingBottom: 18 }}>
            <ActionListCard>
              {items.map((it) => (
                <ActionListTile
                  key={it.key}
                  label={it.label}
                  icon={<it.icon size={20} color={c.onSurfaceVariant} />}
                  onPress={() => {
                    setMenuOpen(false);
                    it.onPress();
                  }}
                />
              ))}
            </ActionListCard>
          </View>
        </SheetScroll>
      </BottomSheet>
    </View>
  );
}

/** One tool in the grid behind the selection bar's More cell. */
export type SelectionChip = { key: string; label: string; emoji: EmojiName; onPress: () => void; disabled?: boolean };

/**
 * Selection header: close on the left, "3 selected" centred with the size of the picked files below it (mono), and a
 * "Select all" / "Deselect all" text button, with a hairline underneath.
 */
export function SelectionHeader({ count, bytes, all, onClose, onSelectAll, onClearSelection }: { count: number; bytes: number; all: boolean; onClose: () => void; onSelectAll: () => void; onClearSelection: () => void }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top, backgroundColor: c.surface, borderBottomWidth: 1, borderBottomColor: c.rule }}>
      <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.xs }}>
        <View style={{ minWidth: 104, alignItems: 'flex-start' }}>
          <BarButton label={t('clearSelectionTooltip')} onPress={onClose}>
            <DuoIcon icon={X} />
          </BarButton>
        </View>
        <View style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
          <Text numberOfLines={1} style={LumenType.appbar}>{t('nSelected', { count })}</Text>
          {bytes > 0 ? (
            <Text numberOfLines={1} muted style={[LumenType.note, { fontFamily: FontFamily.mono }]}>
              {formatSize(bytes)}
            </Text>
          ) : null}
        </View>
        <View style={{ minWidth: 104, alignItems: 'flex-end' }}>
          <Button kind="text" size="s" label={all ? t('deselectAllTooltip') : t('selectAllTooltip')} onPress={all ? onClearSelection : onSelectAll} />
        </View>
      </View>
    </View>
  );
}

/** The system text size from which the selection actions wrap. */
const LARGE_TEXT = 1.15;

/** One cell of the selection bar: a line icon over a label, sharing the width equally; dimmed when off, red when destructive. */
function ActCell({ label, icon, onPress, disabled = false, danger = false, open, wrap = false }: { wrap?: boolean; label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean; danger?: boolean; open?: boolean }) {
  const c = useScheme();
  const tone = danger ? c.stop : c.onSurface;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={open === undefined ? { disabled } : { disabled, expanded: open }} pressedScale={0.96} style={wrap ? { width: '33.33%' } : { flex: 1 }}>
      <View style={{ minHeight: 56, borderRadius: Radii.menu, backgroundColor: open ? c.surfaceContainer : 'transparent', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, opacity: disabled ? 0.45 : 1 }}>
        <DuoIcon icon={icon} size={20} color={tone} />
        <Text numberOfLines={1} style={LumenType.note} color={tone}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/** The 4-column tool grid. */
function ToolGrid({ tools, onPick }: { tools: SelectionChip[]; onPick: (tool: SelectionChip) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: Spacing.sm, paddingBottom: Spacing.sm }}>
      {tools.map((x) => (
        <Pressable key={x.key} onPress={() => onPick(x)} disabled={x.disabled} accessibilityRole="button" accessibilityLabel={x.label} accessibilityState={{ disabled: !!x.disabled }} style={{ width: '25%' }}>
          <View style={{ minHeight: 64, alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.xs, opacity: x.disabled ? 0.45 : 1 }}>
            <Emoji name={x.emoji} size={24} />
            <Text numberOfLines={2} style={[LumenType.note, { textAlign: 'center' }]}>{x.label}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * Selection bar: a rounded bar with a handle, cut, copy, compress, download and delete (each only when the device's
 * permissions allow it) and More. More or the handle unfolds the tool grid in place and darkens the rest of the screen;
 * the system gesture strip stays bright. Delete is the one red action.
 */
export function SelectionBar({ count, onCut, onCopy, onCompress, onDownload, onDelete, caps, offline = false, tools = [] }: { /** Grays what needs the computer now; download and delete are queued instead. */ offline?: boolean; count: number; tools?: SelectionChip[]; onCut: () => void; onCopy: () => void; onCompress: () => void; onDownload: () => void; onDelete: () => void; caps?: Record<FileCapability, boolean> }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  // Six across cuts the labels at large text sizes, so the row becomes two rows of three.
  const wrap = useWindowDimensions().fontScale >= LARGE_TEXT;
  const [open, setOpen] = useState(false);
  const [progress] = useState(() => new Animated.Value(0));
  const off = count === 0;
  const needsPc = off || offline;

  const animate = (to: 0 | 1, done?: () => void) =>
    Animated.timing(progress, { toValue: to, duration: still ? 0 : Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: false }).start(done);
  const show = () => {
    setOpen(true);
    animate(1);
  };
  const hide = (then?: () => void) =>
    animate(0, () => {
      setOpen(false);
      then?.();
    });

  // Nothing the device may do with a selection and no tool to offer: no empty strip.
  if (!can(caps, 'modify') && !can(caps, 'download') && !can(caps, 'delete') && tools.length === 0) return null;

  const panel = (expanded: boolean) => (
    <View style={{ backgroundColor: c.surfaceContainerLowest, borderTopLeftRadius: Radii.card, borderTopRightRadius: Radii.card, elevation: 8 }}>
      <RNPressable onPress={expanded ? () => hide() : show} disabled={tools.length === 0} accessibilityRole="button" accessibilityLabel={t('moreToolsHandle')} accessibilityState={{ expanded }} hitSlop={{ top: 12, bottom: 12 }} style={{ height: 24, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: 32, height: 4, borderRadius: 2, backgroundColor: c.outlineVariant }} />
      </RNPressable>
      {/* The grid takes its own height: a measured, animated height reopened empty. */}
      {expanded ? (
        <Animated.View style={{ opacity: progress }}>
          <ToolGrid tools={tools} onPick={(x) => hide(x.onPress)} />
        </Animated.View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: wrap ? 'wrap' : 'nowrap', paddingHorizontal: Spacing.sm, paddingBottom: Spacing.sm }}>
        {can(caps, 'modify') && can(caps, 'delete') && <ActCell wrap={wrap} label={t('cutButton')} icon={Scissors} disabled={needsPc} onPress={onCut} />}
        {can(caps, 'modify') && <ActCell wrap={wrap} label={t('copyButton')} icon={Copy} disabled={needsPc} onPress={onCopy} />}
        {can(caps, 'modify') && <ActCell wrap={wrap} label={t('compressButton')} icon={Archive} disabled={needsPc} onPress={onCompress} />}
        {can(caps, 'download') && <ActCell wrap={wrap} label={t('downloadButton')} icon={Download} disabled={off} onPress={onDownload} />}
        {can(caps, 'delete') && <ActCell wrap={wrap} label={t('deleteButton')} icon={Trash2} danger disabled={off} onPress={onDelete} />}
        {tools.length > 0 && <ActCell wrap={wrap} label={t('moreTooltip')} icon={EllipsisVertical} open={expanded} onPress={expanded ? () => hide() : show} />}
      </View>
    </View>
  );

  return (
    <View style={{ backgroundColor: c.surface }} onLayout={(e) => useNavHidden.getState().setBarHeight(e.nativeEvent.layout.height - insets.bottom)}>
      {panel(false)}
      <View style={{ height: insets.bottom, backgroundColor: c.surfaceContainerLowest }} />
      <Modal visible={open} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => hide()}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: insets.bottom, backgroundColor: c.scrim, opacity: progress }}>
            <RNPressable accessibilityLabel={t('cancelButton')} onPress={() => hide()} style={{ flex: 1 }} />
          </Animated.View>
          {panel(true)}
          <View style={{ height: insets.bottom, backgroundColor: c.surfaceContainerLowest }} />
        </View>
      </Modal>
    </View>
  );
}
