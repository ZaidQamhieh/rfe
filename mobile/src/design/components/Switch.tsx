import { useEffect, useState } from 'react';
import { Animated, Easing, View } from 'react-native';

import { useScheme } from '../theme';
import { Motion } from '../tokens';
import { useReducedMotion } from './useReducedMotion';

const TRACK_W = 52;
const TRACK_H = 32;
const BORDER = 2;
const KNOB = 24;
/** The knob is drawn at 24 and scaled to 16 while off. */
const KNOB_OFF_SCALE = 16 / KNOB;
/** Knob offset inside the border. */
const OFF_X = (TRACK_H - KNOB) / 2 - BORDER;
const ON_X = TRACK_W - KNOB - OFF_X - 2 * BORDER;

/**
 * Ring switch: a 52x32 track. Off: translucent fill, rule-2 outline, a 16 ink-3 knob at the left. On: accent track,
 * a 24 on-accent knob at the right. Moves in 300 ms, instantly with reduced motion.
 */
export function MockupSwitch({ value }: { value: boolean }) {
  const c = useScheme();
  const x = useState(() => new Animated.Value(value ? 1 : 0))[0];
  const still = useReducedMotion();
  useEffect(() => {
    Animated.timing(x, { toValue: value ? 1 : 0, duration: still ? 0 : Motion.ms, easing: Easing.bezier(...Motion.easing), useNativeDriver: true }).start();
  }, [value, x, still]);
  return (
    <View
      style={{ width: TRACK_W, height: TRACK_H, borderRadius: TRACK_H / 2, backgroundColor: value ? c.primary : c.fill2, borderWidth: BORDER, borderColor: value ? c.primary : c.rule2 }}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
    >
      <Animated.View
        style={{
          position: 'absolute',
          top: OFF_X,
          left: 0,
          width: KNOB,
          height: KNOB,
          borderRadius: KNOB / 2,
          backgroundColor: value ? c.onPrimary : c.outline,
          transform: [
            { translateX: x.interpolate({ inputRange: [0, 1], outputRange: [OFF_X, ON_X] }) },
            { scale: x.interpolate({ inputRange: [0, 1], outputRange: [KNOB_OFF_SCALE, 1] }) },
          ],
        }}
      />
    </View>
  );
}
