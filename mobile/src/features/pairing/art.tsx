import { Laptop, Smartphone } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, View } from 'react-native';

import { Text, useReducedMotion } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Motion, Radii, Spacing } from '../../design/tokens';

/** A 0 to 1 value that repeats every [ms] while [on]; it stays at 0 with animations removed. */
function useLoop(ms: number, on: boolean): Animated.Value {
  const reduced = useReducedMotion();
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!on || reduced) return;
    const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => {
      loop.stop();
      value.setValue(0);
    };
  }, [value, ms, on, reduced]);
  return value;
}

/** The phone and the computer with the line between them: apart, being contacted (a dot travels) or joined. */
export function RouteLine({ state }: { state: 'apart' | 'contacting' | 'joined' }) {
  const c = useScheme();
  const travel = useLoop(Motion.ms * 4, state === 'contacting');
  const [width, setWidth] = useState(0);
  const node = (ring: string, children: ReactNode) => (
    <View style={{ width: 56, height: 56, borderRadius: Radii.card, borderWidth: 1.5, borderColor: ring, backgroundColor: c.surfaceContainerLowest, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
  );
  return (
    <View style={{ height: 72, flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg }} importantForAccessibility="no-hide-descendants">
      {node(c.rule2, <Smartphone size={24} color={c.onSurface} />)}
      <View style={{ flex: 1, height: 2, marginHorizontal: Spacing.sm, backgroundColor: state === 'joined' ? c.onSurface : c.fill2 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {state === 'contacting' ? (
          <Animated.View style={{ position: 'absolute', top: -5, left: 0, width: 12, height: 12, borderRadius: Radii.card, backgroundColor: c.onSurface, transform: [{ translateX: travel.interpolate({ inputRange: [0, 1], outputRange: [0, Math.max(0, width - 12)] }) }] }} />
        ) : null}
      </View>
      {node(state === 'joined' ? c.go : c.rule2, <Laptop size={24} color={c.onSurface} />)}
    </View>
  );
}

/** A drawing of the computer's screen, showing [children]: what to look for over there. */
export function ComputerArt({ children, label }: { children: ReactNode; label?: string }) {
  const c = useScheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: Spacing.md }} accessible={!!label} accessibilityLabel={label}>
      <View style={{ width: 208, minHeight: 128, borderRadius: Spacing.md2, borderWidth: 2, borderColor: c.onSurface, backgroundColor: c.surfaceContainerLowest, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, padding: Spacing.md2 }}>{children}</View>
      <View style={{ width: 32, height: 16, backgroundColor: c.onSurfaceVariant }} />
      <View style={{ width: 88, height: 4, borderRadius: Radii.file, backgroundColor: c.onSurfaceVariant }} />
    </View>
  );
}

/** The small caption inside [ComputerArt]. */
export function ArtCaption({ children }: { children: string }) {
  return (
    <Text style={[LumenType.meta, { textAlign: 'center' }]} muted maxFontSizeMultiplier={1.2}>
      {children}
    </Text>
  );
}

/** Where blips sit on the radar, as fractions of its size. */
const BLIPS = [
  { left: 0.74, top: 0.2 },
  { left: 0.14, top: 0.66 },
  { left: 0.68, top: 0.74 },
  { left: 0.2, top: 0.18 },
];
const RADAR = 144;

/** The phone in three circles, with a hand sweeping while it looks and one dot per computer that answered. */
export function Radar({ scanning, found }: { scanning: boolean; found: number }) {
  const c = useScheme();
  const turn = useLoop(Motion.ms * 8, scanning);
  const circle = (size: number) => <View key={size} style={{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 1, borderColor: c.rule2 }} />;
  return (
    <View style={{ width: RADAR, height: RADAR, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }} importantForAccessibility="no-hide-descendants">
      {[RADAR, RADAR - 48, RADAR - 96].map(circle)}
      {scanning ? (
        <Animated.View style={{ position: 'absolute', width: RADAR, height: RADAR, alignItems: 'center', transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
          <View style={{ width: 2, height: RADAR / 2, backgroundColor: c.onSurfaceVariant }} />
        </Animated.View>
      ) : null}
      {BLIPS.slice(0, found).map((b) => (
        <View key={b.left} style={{ position: 'absolute', left: b.left * RADAR, top: b.top * RADAR, width: Spacing.sm, height: Spacing.sm, borderRadius: Radii.file, backgroundColor: c.onSurface }} />
      ))}
      <View style={{ width: 40, height: 40, borderRadius: Radii.card, backgroundColor: c.primary, alignItems: 'center', justifyContent: 'center' }}>
        <Smartphone size={20} color={c.onPrimary} />
      </View>
    </View>
  );
}
