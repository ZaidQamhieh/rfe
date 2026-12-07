import { ArrowLeft, CircleAlert, File as FileIcon, MoreVertical, RefreshCw } from 'lucide-react-native';
import { createContext, useContext, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Entry } from '../../core/api/models';
import { formatSize } from '../../core/format';
import { DuoIcon, Pressable, Text } from '../../design/components';
import { RetryButton } from '../../design/components/RetryButton';
import { StatePage } from '../../design/components/StatePage';
import { PREVIEW_BAR_HEIGHT } from './pagerChip';
import { formatModified } from './previewFacts';
import { mix } from '../../design/color';
import { LumenType } from '../../design/lumen';
import { ON_DARK } from '../../design/overlayPalette';
import { useScheme } from '../../design/theme';
import { Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';

/** The mockup `.iconbtn`: a 40 dp round glyph button in a 48 dp touch target, colour-adjustable for dark media canvases. */
export function PreviewIconButton({ label, onPress, selected, children }: { label: string; onPress: () => void; selected?: boolean; children: ReactNode }) {
  const c = useScheme();
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} accessibilityState={selected === undefined ? undefined : { selected }} pressedScale={0.9} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: 40, height: 40, borderRadius: Radii.stadium, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? mix(c.primary, c.surface, 0.2) : 'transparent' }}>{children}</View>
    </Pressable>
  );
}

/**
 * Preview top bar (`.bar`): back, the file name cut in the middle with "size · modified" under it, any per-viewer
 * actions, then "…". A photo shows its name in the sheet instead ([untitled]). On video it floats as translucent black with white foreground over the media.
 */
export function PreviewTopBar({ entry, onDark, onBack, onMore, leading, untitled = false }: { entry: Entry; untitled?: boolean; onDark: boolean; onBack: () => void; onMore: () => void; leading?: ReactNode }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const fg = onDark ? ON_DARK.ink : c.onSurface;
  const dim = onDark ? ON_DARK.inkDim : c.onSurfaceVariant;
  const subtitle = [formatSize(entry.size), formatModified(entry.modified)].filter(Boolean).join(' · ');
  return (
    <View style={{ paddingTop: insets.top, minHeight: PREVIEW_BAR_HEIGHT + insets.top, paddingHorizontal: Spacing.xs, flexDirection: 'row', alignItems: 'center', backgroundColor: onDark ? ON_DARK.bar : c.surfaceContainerLowest }}>
      <PreviewIconButton label={t('searchBack')} onPress={onBack}>
        <DuoIcon icon={ArrowLeft} size={24} color={fg} />
      </PreviewIconButton>
      {untitled ? (
        <View style={{ flex: 1 }} />
      ) : (
        <View style={{ flex: 1, minWidth: 0, paddingLeft: Spacing.xs }}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={[LumenType.rowTitle, { fontSize: 17 }]} color={fg}>{entry.name}</Text>
          {subtitle ? <Text numberOfLines={1} style={LumenType.meta} color={dim}>{subtitle}</Text> : null}
        </View>
      )}
      {leading}
      <PreviewIconButton label={t('moreTooltip')} onPress={onMore}>
        <DuoIcon icon={MoreVertical} size={24} color={fg} />
      </PreviewIconButton>
    </View>
  );
}

export function PreviewLoading({ message, onDark }: { message?: string; onDark?: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md }}>
      <ActivityIndicator color={onDark ? ON_DARK.ink : undefined} />
      {message ? <Text muted color={onDark ? ON_DARK.inkSoft : undefined}>{message}</Text> : null}
    </View>
  );
}

/** True when the computer will refuse the file however often it is asked, so no Retry is offered. */
export const PreviewRefused = createContext(false);

export function PreviewError({ message, onRetry, onDark }: { message: string; onRetry?: () => void; onDark?: boolean }) {
  const c = useScheme();
  const refused = useContext(PreviewRefused);
  return (
    <StatePage tone="stop" percent={100} icon={<CircleAlert size={40} color={c.error} />} title={message} ink={onDark ? ON_DARK.ink : undefined} alert>
      {onRetry && !refused ? (
        <RetryButton kind="neutral" label={t('retryButton')} onRetry={onRetry} renderIcon={(k) => <RefreshCw size={18} color={k} />} />
      ) : null}
    </StatePage>
  );
}

export function PreviewTooLarge({ size, onDark }: { size: number; onDark?: boolean }) {
  const c = useScheme();
  return <StatePage icon={<FileIcon size={40} color={c.outline} />} title={t('fileTooLargeToPreview', { sizeLabel: formatSize(size) })} ink={onDark ? ON_DARK.ink : undefined} />;
}
