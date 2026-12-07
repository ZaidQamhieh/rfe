import { useSegments } from 'expo-router';
import { ChevronDown, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, X, type LucideIcon } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Animated, Dimensions, Easing, PanResponder, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';

import { formatSize } from '../../core/format';
import { humanizeError } from '../../core/humanizeError';
import { Button, Pressable, Text } from '../../design/components';
import { useNavHidden } from '../../design/components/BottomNav';
import { useReducedMotion } from '../../design/components/useReducedMotion';
import { LumenSize, LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Motion, Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { previewExtension } from '../preview/previewKind';
import { useAudio, type DockMode } from './audioStore';
import { clock } from './audioText';
import { CoverArt } from './CoverArt';

const PILL = 88;
const BUBBLE = 72;
const CARD = 420;
const EDGE = 12;

function Control({ icon: Icon, label, onPress, size = 22, filled, diameter = 48 }: { icon: LucideIcon; label: string; onPress: () => void; size?: number; filled?: boolean; diameter?: number }) {
  const c = useScheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <View style={{ width: diameter, height: diameter, borderRadius: Radii.stadium, backgroundColor: filled ? c.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={size} color={filled ? c.onPrimary : c.onSurface} />
      </View>
    </Pressable>
  );
}

/** The cover inside its progress ring: the whole face of the bubble and the left end of the pill. */
function RingedCover({ cover, progress }: { cover: string | null; progress: number }) {
  const c = useScheme();
  const r = (BUBBLE - 4) / 2;
  const around = 2 * Math.PI * r;
  return (
    <View style={{ width: BUBBLE, height: BUBBLE, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={BUBBLE} height={BUBBLE} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
        <Circle cx={BUBBLE / 2} cy={BUBBLE / 2} r={r} stroke={c.rule2} strokeWidth={4} fill="none" />
        <Circle cx={BUBBLE / 2} cy={BUBBLE / 2} r={r} stroke={c.primary} strokeWidth={4} strokeLinecap="round" strokeDasharray={`${around}`} strokeDashoffset={around * (1 - progress)} fill="none" />
      </Svg>
      <CoverArt uri={cover} size={BUBBLE - 8} radius={Radii.stadium} />
    </View>
  );
}

/**
 * The app-wide player: a pill with previous, play and next; a bubble that drags to either bottom corner; and the full
 * player. It rides above the navigation bar or the selection bar and keeps playing while the user browses.
 */
export function AudioDock() {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const segments = useSegments() as string[];
  const { width } = useWindowDimensions();
  const still = useReducedMotion();
  const audio = useAudio();
  const { host, queue, index, mode, status, playing, position, duration, cover, pause } = audio;
  const navHidden = useNavHidden((s) => s.hidden);
  const barHeight = useNavHidden((s) => s.barHeight);
  const [trackWidth, setTrackWidth] = useState(1);
  const [shape] = useState(() => new Animated.Value(0));
  const [turn] = useState(() => new Animated.Value(0));
  const [drag] = useState(() => new Animated.Value(0));

  // A selection takes the bottom edge, so the pill steps back to its bubble.
  const shown: DockMode = navHidden && mode === 'pill' ? 'right' : mode;
  const bubble = shown === 'left' || shown === 'right';
  const full = width - EDGE * 2;
  const target = { w: bubble ? BUBBLE : full, h: shown === 'card' ? CARD : bubble ? BUBBLE : PILL, x: shown === 'right' ? width - EDGE - BUBBLE : EDGE };
  const [from, setFrom] = useState(target);
  const [to, setTo] = useState(target);
  if (to.w !== target.w || to.h !== target.h || to.x !== target.x) {
    setFrom(to);
    setTo(target);
  }
  useEffect(() => {
    shape.setValue(0);
    Animated.timing(shape, { toValue: 1, duration: still ? 0 : Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: false }).start();
  }, [to, shape, still]);
  // Docking: the cover makes one full turn as it becomes the bubble.
  useEffect(() => {
    if (!bubble || still) return;
    turn.setValue(0);
    Animated.timing(turn, { toValue: 1, duration: Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: false }).start();
  }, [bubble, still, turn]);

  // The preview has its own controls (and videos their own sound), so the dock steps aside there.
  const onPreview = segments[0] === 'preview';
  // Locking the app unmounts the dock: stop the sound with it.
  useEffect(() => () => pause(), [pause]);

  const [responder] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => ['left', 'right'].includes(useAudio.getState().mode) && Math.abs(g.dx) > 8,
      onPanResponderMove: (_e, g) => drag.setValue(g.dx),
      onPanResponderRelease: (_e, g) => {
        drag.setValue(0);
        useAudio.getState().setMode(g.moveX < Dimensions.get('window').width / 2 ? 'left' : 'right');
      },
      onPanResponderTerminate: () => drag.setValue(0),
    }),
  );

  const entry = queue[index];
  if (!host || !entry || onPreview) return null;

  const inTabs = segments[0] === '(tabs)';
  const bottom = insets.bottom + EDGE + (navHidden ? barHeight : inTabs ? LumenSize.dockHeight : 0);
  const surface = { backgroundColor: c.surfaceContainerLowest, borderWidth: 1, borderColor: c.rule2, elevation: 8 } as const;

  if (mode === 'closed') {
    return (
      <View style={[surface, { position: 'absolute', left: EDGE, right: EDGE, bottom, minHeight: 48, borderRadius: Radii.menu, flexDirection: 'row', alignItems: 'center', paddingLeft: Spacing.md }]}>
        <Text style={[LumenType.note, { flex: 1 }]} accessibilityLiveRegion="polite">{t('playerClosed')}</Text>
        <Button kind="text" size="s" label={t('undoButton')} onPress={audio.undo} />
      </View>
    );
  }

  const progress = duration > 0 ? Math.min(position / duration, 1) : 0;
  const state = status === 'loading' ? t('loadingAudio') : status === 'error' ? t('couldNotLoadAudio', { error: humanizeError(audio.error) }) : `${playing ? t('playerPlaying') : t('playerPaused')} · ${clock(position)}`;
  const playPause = playing ? t('trPause') : t('playLabel');
  const lerp = (a: number, b: number) => shape.interpolate({ inputRange: [0, 1], outputRange: [a, b] });
  const spin = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <Animated.View {...responder.panHandlers} style={{ position: 'absolute', bottom, left: 0, transform: [{ translateX: Animated.add(lerp(from.x, to.x), drag) }] }}>
      <Animated.View style={[surface, { width: lerp(from.w, to.w), height: lerp(from.h, to.h), borderRadius: shown === 'card' ? Radii.card : PILL / 2, overflow: 'hidden', justifyContent: 'flex-end' }]}>
        {shown === 'card' ? (
          <View style={{ height: CARD, paddingHorizontal: Spacing.md, paddingBottom: Spacing.md, alignItems: 'center', gap: Spacing.sm }}>
            <View style={{ alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between' }}>
              <Control icon={ChevronDown} size={26} label={t('playerMinimise')} onPress={() => audio.setMode('pill')} />
              <Control icon={X} label={t('playerClose')} onPress={audio.close} />
            </View>
            <CoverArt uri={cover} size={168} radius={Radii.card} />
            <View style={{ alignSelf: 'stretch', alignItems: 'center' }}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={LumenType.rowTitle}>{entry.name}</Text>
              <Text numberOfLines={1} style={LumenType.meta} muted>{status === 'ready' ? [previewExtension(entry.name).toUpperCase(), formatSize(entry.size), host.label].filter(Boolean).join(' · ') : state}</Text>
            </View>
            <View style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: Spacing.sm }}>
              <Text style={LumenType.monoSmall} muted>{clock(position)}</Text>
              <Pressable
                style={{ flex: 1 }}
                pressedScale={1}
                accessibilityRole="adjustable"
                accessibilityLabel={t('seekLabel')}
                accessibilityValue={{ text: `${clock(position)} / ${clock(duration)}` }}
                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                onAccessibilityAction={(e) => audio.seek(position + (e.nativeEvent.actionName === 'increment' ? 10 : -10))}
                onLayout={(e) => setTrackWidth(Math.max(e.nativeEvent.layout.width, 1))}
                onPress={(e) => audio.seek((e.nativeEvent.locationX / trackWidth) * duration)}
              >
                <View style={{ height: 48, justifyContent: 'center' }}>
                  <View style={{ height: 6, borderRadius: Radii.stadium, backgroundColor: c.surfaceContainerHighest, overflow: 'hidden' }}>
                    <View style={{ width: `${progress * 100}%`, height: 6, backgroundColor: c.primary }} />
                  </View>
                </View>
              </Pressable>
              <Text style={LumenType.monoSmall} muted>{clock(duration)}</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm }}>
              <Control icon={SkipBack} label={t('playerPrevious')} onPress={() => audio.skip(-1)} />
              <Control icon={RotateCcw} label={t('playerBack10')} onPress={() => audio.seek(position - 10)} />
              <Control icon={playing ? Pause : Play} size={28} filled diameter={64} label={playPause} onPress={audio.toggle} />
              <Control icon={RotateCw} label={t('playerForward10')} onPress={() => audio.seek(position + 10)} />
              <Control icon={SkipForward} label={t('playerNext')} onPress={() => audio.skip(1)} />
            </View>
          </View>
        ) : (
          <View style={{ height: bubble ? BUBBLE - 2 : PILL - 2, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: bubble ? 0 : Spacing.sm, justifyContent: bubble ? 'center' : 'flex-start' }}>
            <Pressable onPress={() => audio.setMode(bubble ? 'pill' : 'right')} disabled={bubble && navHidden} accessibilityRole="button" accessibilityLabel={bubble ? t('playerOpenBubble', { name: entry.name, state }) : t('playerToBubble')}>
              <Animated.View style={{ transform: [{ rotate: spin }] }}>
                <RingedCover cover={cover} progress={progress} />
              </Animated.View>
            </Pressable>
            {bubble ? null : (
              <>
                <Pressable style={{ flex: 1, minWidth: 0 }} onPress={() => audio.setMode('card')} accessibilityRole="button" accessibilityLabel={`${t('playerOpen')}. ${entry.name}. ${state}`}>
                  <View style={{ minHeight: 48, justifyContent: 'center' }}>
                    <Text numberOfLines={1} style={LumenType.rowTitle}>{entry.name}</Text>
                    <Text numberOfLines={1} style={LumenType.meta} muted>{state}</Text>
                  </View>
                </Pressable>
                <Control icon={SkipBack} label={t('playerPrevious')} onPress={() => audio.skip(-1)} />
                <Control icon={playing ? Pause : Play} filled label={playPause} onPress={audio.toggle} />
                <Control icon={SkipForward} label={t('playerNext')} onPress={() => audio.skip(1)} />
              </>
            )}
          </View>
        )}
      </Animated.View>
    </Animated.View>
  );
}
