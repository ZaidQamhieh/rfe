import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { useScheme } from '../theme';
import { Motion } from '../tokens';
import { useReducedMotion } from './useReducedMotion';

/** Fixed size on every screen and state (DESIGN.md "Fixed sizes"). */
export const RING_SIZE = 168;
const BOX = 216;
const RADIUS = 96;
const STROKE = 10;
export const RING_LENGTH = 603;
const PAUSED_DASH = '6 24.16';
/** The paused ring turns once in 24 s: "held, not dead". */
const PAUSED_TURN_MS = 24_000;

export type RingTone = 'ink' | 'stop' | 'go';

const ArcCircle = Animated.createAnimatedComponent(Circle);

/** Arc length for a percentage, clamped to the circle. */
export const ringArc = (percent: number): number => (RING_LENGTH * Math.min(100, Math.max(0, percent))) / 100;

/**
 * Ring's hero: a track with an arc from the top. `percent` draws that share (omit it for the "not set up" outline);
 * `paused` draws the slowly turning amber dashes instead. `children` is the middle: a figure and caption, or a 40 icon.
 * `label` says the same as the middle for screen readers.
 */
export function Ring({ percent, tone = 'ink', paused = false, draw = false, label, children }: { percent?: number; tone?: RingTone; paused?: boolean; draw?: boolean; label: string; children?: ReactNode }) {
  const c = useScheme();
  const still = useReducedMotion();
  const turn = useState(() => new Animated.Value(0))[0];
  /** 1 = nothing drawn yet, 0 = the whole arc. */
  const gap = useState(() => new Animated.Value(draw ? 1 : 0))[0];
  useEffect(() => {
    if (!draw) return;
    if (still) {
      gap.setValue(0);
      return;
    }
    const run = Animated.timing(gap, { toValue: 0, duration: Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: false });
    run.start();
    return () => run.stop();
  }, [draw, gap, still]);
  useEffect(() => {
    if (!paused || still) return;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: PAUSED_TURN_MS, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => {
      loop.stop();
      turn.setValue(0);
    };
  }, [paused, still, turn]);
  const color = paused ? c.wait : tone === 'stop' ? c.stop : tone === 'go' ? c.go : c.onSurface;
  const arc = percent === undefined ? 0 : ringArc(percent);
  const circle = { cx: BOX / 2, cy: BOX / 2, r: RADIUS, strokeWidth: STROKE, fill: 'none' as const };
  return (
    <View accessible accessibilityLabel={label} style={{ width: RING_SIZE, height: RING_SIZE, alignSelf: 'center' }}>
      <Animated.View style={{ position: 'absolute', transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['-90deg', '270deg'] }) }] }}>
        <Svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${BOX} ${BOX}`}>
          <Circle {...circle} stroke={c.fill2} />
          {paused ? (
            <Circle {...circle} stroke={color} strokeLinecap="round" strokeDasharray={PAUSED_DASH} />
          ) : arc > 0 && draw ? (
            <ArcCircle {...circle} stroke={color} strokeLinecap="round" strokeDasharray={`${arc} ${RING_LENGTH}`} strokeDashoffset={gap.interpolate({ inputRange: [0, 1], outputRange: [0, arc] })} />
          ) : arc > 0 ? (
            <Circle {...circle} stroke={color} strokeLinecap="round" strokeDasharray={arc >= RING_LENGTH ? undefined : `${arc} ${RING_LENGTH}`} />
          ) : null}
        </Svg>
      </Animated.View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
    </View>
  );
}
