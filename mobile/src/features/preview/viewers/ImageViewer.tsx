import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Animated, PanResponder, View, type GestureResponderEvent } from 'react-native';

import type { Entry } from '../../../core/api/models';
import type { Host } from '../../../core/models/host';
import { Text } from '../../../design/components';
import { ON_DARK } from '../../../design/overlayPalette';
import { Radii, Spacing } from '../../../design/tokens';
import { humanizeError } from '../../../core/humanizeError';
import { t } from '../../../i18n';
import { PreviewError, PreviewLoading, PreviewTooLarge } from '../PreviewChrome';
import { MAX_IN_MEMORY_PREVIEW_BYTES, usePreviewFile } from '../previewFile';
import { swipeDirection, type SwipeDirection } from '../swipeNav';
import { createZoomGesture, DOUBLE_TAP_MS, TAP_SLOP } from '../zoomGesture';

/** Largest size of the zoom minimap. */
const MAP_WIDTH = 76;
const MAP_MAX_HEIGHT = 100;

const distance = (e: GestureResponderEvent) => {
  const [a, b] = e.nativeEvent.touches;
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
};

/**
 * Pinch / double-tap zoom and pan-while-zoomed, bound to Animated values; logic lives in zoomGesture.ts. A one-finger
 * horizontal swipe at 1x is reported through [setOnSwipe], so the pager moves even when this view holds the touch.
 */
function createZoom() {
  const scale = new Animated.Value(1);
  const tx = new Animated.Value(0);
  const ty = new Animated.Value(0);
  let onZoom: ((zoomed: boolean) => void) | undefined;
  let onSwipe: ((dir: SwipeDirection) => void) | undefined;
  let onTap: (() => void) | undefined;
  let onView: ((v: ZoomView) => void) | undefined;
  // A single tap waits out the double-tap window, so zooming never also toggles the sheet.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const z = createZoomGesture((v, zoomedChanged) => {
    scale.setValue(v.scale);
    tx.setValue(v.x);
    ty.setValue(v.y);
    onView?.({ scale: v.scale, x: v.x, y: v.y });
    if (zoomedChanged !== null) onZoom?.(zoomedChanged);
  });
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    // Single-finger moves at 1x belong to the pager; pinches and pans while zoomed are ours.
    onMoveShouldSetPanResponder: (e) => e.nativeEvent.touches.length >= 2 || z.zoomed(),
    onPanResponderTerminationRequest: () => z.canRelease(),
    onPanResponderGrant: (e) => z.start(distance(e)),
    onPanResponderMove: (e, gs) => z.move(distance(e), gs.dx, gs.dy),
    onPanResponderRelease: (_e, gs) => {
      // Read before z.end, which clears the pinch flag: a pinch or a drag while zoomed is never a page swipe.
      const dir = z.canRelease() ? swipeDirection({ dx: gs.dx, dy: gs.dy, vx: gs.vx }) : 0;
      const tap = z.canRelease() && Math.abs(gs.dx) < TAP_SLOP && Math.abs(gs.dy) < TAP_SLOP;
      z.end(gs.dx, gs.dy, Date.now());
      if (tap && pending) {
        clearTimeout(pending);
        pending = undefined;
      } else if (tap) {
        pending = setTimeout(() => {
          pending = undefined;
          onTap?.();
        }, DOUBLE_TAP_MS);
      }
      if (dir !== 0) onSwipe?.(dir);
    },
  });
  return {
    scale,
    tx,
    ty,
    panHandlers: responder.panHandlers,
    setOnZoom: (cb?: (zoomed: boolean) => void) => {
      onZoom = cb;
    },
    setOnSwipe: (cb?: (dir: SwipeDirection) => void) => {
      onSwipe = cb;
    },
    setOnView: (cb?: (v: ZoomView) => void) => {
      onView = cb;
    },
    setOnTap: (cb?: () => void) => {
      onTap = cb;
      if (!cb) clearTimeout(pending);
    },
  };
}

/**
 * Port of ImagePreviewScreen: black canvas, fit-to-screen, pinch / double-tap zoom and pan while
 * zoomed. [onZoomChange] lets the pager stop paging while the image is zoomed in.
 */
export function ImageViewer({ host, entry, onZoomChange, onSwipe, onTap, onReady }: { onTap?: () => void; onReady?: (ready: boolean) => void; host: Host; entry: Entry; onZoomChange?: (zoomed: boolean) => void; onSwipe?: (dir: SwipeDirection) => void }) {
  const { state, retry } = usePreviewFile(host, entry, MAX_IN_MEMORY_PREVIEW_BYTES);
  const [zoom] = useState(createZoom);
  useEffect(() => zoom.setOnZoom(onZoomChange), [zoom, onZoomChange]);
  useEffect(() => zoom.setOnSwipe(onSwipe), [zoom, onSwipe]);
  useEffect(() => {
    zoom.setOnTap(onTap);
    return () => zoom.setOnTap(undefined);
  }, [zoom, onTap]);
  const [view, setView] = useState<ZoomView>({ scale: 1, x: 0, y: 0 });
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    zoom.setOnView(setView);
    return () => zoom.setOnView(undefined);
  }, [zoom]);
  // A file that downloads but does not decode would otherwise be a blank black page.
  const [broken, setBroken] = useState<string | null>(null);
  const unreadable = state.status === 'ready' && broken === state.uri;
  // Until the picture is there, a tap cannot reach it, so the screen keeps the sheet up.
  const ready = !unreadable && state.status !== 'loading' && state.status !== 'tooLarge' && state.status !== 'error';
  useEffect(() => onReady?.(ready), [ready, onReady]);

  if (state.status === 'loading') return <PreviewLoading />;
  if (state.status === 'tooLarge') return <PreviewTooLarge size={state.size} />;
  if (state.status === 'error') return <PreviewError message={humanizeError(state.error)} onRetry={retry} />;
  if (unreadable) return <PreviewError message={t('imageUnreadable')} />;
  return (
    <View style={{ flex: 1, backgroundColor: ON_DARK.canvas, overflow: 'hidden' }} accessible accessibilityRole="imagebutton" accessibilityLabel={entry.name} onAccessibilityTap={onTap} onLayout={(e) => setBox(e.nativeEvent.layout)} {...zoom.panHandlers}>
      <Animated.View style={{ flex: 1, transform: [{ translateX: zoom.tx }, { translateY: zoom.ty }, { scale: zoom.scale }] }}>
        <Image source={{ uri: state.uri }} style={{ flex: 1 }} contentFit="contain" accessibilityLabel={entry.name} onError={() => setBroken(state.uri)} />
      </Animated.View>
      {view.scale > 1.05 && box.width > 0 ? <Minimap uri={state.uri} view={view} box={box} /> : null}
    </View>
  );
}

type ZoomView = { scale: number; x: number; y: number };

/** Where the screen sits on the whole picture while zoomed, with the zoom factor above it. */
function Minimap({ uri, view, box }: { uri: string; view: ZoomView; box: { width: number; height: number } }) {
  const height = Math.min(MAP_MAX_HEIGHT, (MAP_WIDTH * box.height) / box.width);
  const width = (height * box.width) / box.height;
  const part = 1 / view.scale;
  const left = 0.5 - view.x / (view.scale * box.width) - part / 2;
  const top = 0.5 - view.y / (view.scale * box.height) - part / 2;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', right: Spacing.md2, bottom: Spacing.md2, alignItems: 'flex-end', gap: Spacing.xs }}>
      <Text variant="bodySmall" color={ON_DARK.ink}>{`${view.scale.toFixed(1)}×`}</Text>
      <View style={{ width, height, borderRadius: Radii.sm, overflow: 'hidden', borderWidth: 2, borderColor: ON_DARK.ink, backgroundColor: ON_DARK.canvas }}>
        <Image source={{ uri }} style={{ flex: 1 }} contentFit="contain" />
        <View style={{ position: 'absolute', left: `${left * 100}%`, top: `${top * 100}%`, width: `${part * 100}%`, height: `${part * 100}%`, borderWidth: 2, borderColor: ON_DARK.ink }} />
      </View>
    </View>
  );
}
