import { useRef, useState, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { LumenType } from '../lumen';
import { Spacing } from '../tokens';
import { Ring, RING_SIZE, type RingTone } from './Ring';
import { Text } from './Text';

/** Where the ring's centre sits on every state page, as a share of the screen height (DESIGN.md "State pages"). */
const CENTRE_AT = 0.45;

/**
 * A page whose whole content is a ring, its heading and line, and its buttons: empty, offline, nothing found, load
 * failed. The ring's centre is 45% down the screen on every one, wherever the page starts under the bars.
 */
export function StatePage({ icon, title, line, tone, percent, alert, ink, children }: { icon?: ReactNode; title: string; line?: string; tone?: RingTone; percent?: number; alert?: boolean; /** Text colour on a dark media canvas. */ ink?: string; children?: ReactNode }) {
  const screen = useWindowDimensions().height;
  const box = useRef<View>(null);
  const [frame, setFrame] = useState({ y: 0, height: 0 });
  const [content, setContent] = useState(0);
  const wanted = screen * CENTRE_AT - frame.y - RING_SIZE / 2;
  // Never so low that the buttons leave the page.
  const room = frame.height > 0 ? frame.height - content : wanted;
  const top = Math.max(Spacing.md, Math.min(wanted, room));
  return (
    <View
      ref={box}
      collapsable={false}
      onLayout={(e) => {
        const { height } = e.nativeEvent.layout;
        box.current?.measureInWindow((_x, y) => setFrame({ y, height }));
      }}
      style={{ flex: 1, alignSelf: 'stretch' }}
      accessibilityRole="summary"
    >
      <View onLayout={(e) => setContent(e.nativeEvent.layout.height)} style={{ marginTop: top, alignItems: 'center', paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md }}>
        <Ring tone={tone} percent={percent} label={title}>
          {icon}
        </Ring>
        <Text accessibilityRole="header" color={ink} style={[LumenType.appbar, { alignSelf: 'stretch', marginTop: Spacing.md, textAlign: 'center' }]}>
          {title}
        </Text>
        {line ? (
          <Text muted color={ink} accessibilityRole={alert ? 'alert' : undefined} style={[LumenType.note, { marginTop: Spacing.xs, textAlign: 'center' }]}>
            {line}
          </Text>
        ) : null}
        {children ? <View style={{ alignSelf: 'stretch', marginTop: Spacing.lg, gap: Spacing.sm }}>{children}</View> : null}
      </View>
    </View>
  );
}
