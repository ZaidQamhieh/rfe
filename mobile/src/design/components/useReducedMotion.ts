import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** The phone's "remove animations" setting, kept current. False until the first answer arrives. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo?.isReduceMotionEnabled?.()
      ?.then((on) => live && setReduced(on))
      .catch(() => {});
    const sub = AccessibilityInfo?.addEventListener?.('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      sub?.remove();
    };
  }, []);
  return reduced;
}
