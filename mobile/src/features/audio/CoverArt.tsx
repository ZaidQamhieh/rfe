import { Image } from 'expo-image';
import { View } from 'react-native';

import { Emoji } from '../../design/components';
import { useScheme } from '../../design/theme';

/** The picture embedded in the audio file, else the default audio picture. */
export function CoverArt({ uri, size, radius }: { uri: string | null; size: number; radius: number }) {
  const c = useScheme();
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', backgroundColor: c.surfaceContainer, alignItems: 'center', justifyContent: 'center' }}>
      {uri ? <Image source={{ uri }} style={{ width: size, height: size }} contentFit="cover" /> : <Emoji name="audio_bars" size={Math.round(size / 2)} />}
    </View>
  );
}
