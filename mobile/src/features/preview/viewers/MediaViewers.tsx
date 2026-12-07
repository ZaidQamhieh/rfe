import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { ChevronDown, Video as VideoIcon } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { Entry, Health } from '../../../core/api/models';
import type { Host } from '../../../core/models/host';
import { mediaProxy } from '../../../core/native';
import { BottomSheet, Button, Pressable, RadioCard, SheetHead, Text, useToast } from '../../../design/components';
import { LumenType } from '../../../design/lumen';
import { ON_DARK } from '../../../design/overlayPalette';
import { Radii, Spacing } from '../../../design/tokens';
import { useAudio } from '../../audio/audioStore';
import { CoverArt } from '../../audio/CoverArt';
import { t } from '../../../i18n';
import { clientForHost } from '../../../services';
import { hashKey } from '../../../core/hash';
import { humanizeError } from '../../../core/humanizeError';
import { ignoreError } from '../../../core/log';
import { fullscreenOrientationFor, type VideoSize } from '../fullscreenOrientation';
import { leaseMediaProxy } from '../mediaProxyLease';
import { PreviewError, PreviewLoading } from '../PreviewChrome';
import { qualityChoices, resumePosition, transcodeErrorMessage, type VideoQualityChoice } from '../videoQuality';

/**
 * Port of VideoPreviewScreen: streams through the native loopback proxy (the player never sees the
 * pin or token) and seeks with Range. Only the current pager page streams; neighbours show a still.
 */
export function VideoViewer({ host, entry, isCurrent }: { host: Host; entry: Entry; isCurrent: boolean }) {
  if (!isCurrent) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: ON_DARK.canvas }}>
        <VideoIcon size={48} color={ON_DARK.inkDim} />
      </View>
    );
  }
  return <VideoStream host={host} entry={entry} />;
}

/**
 * One video with a source choice. "Original" is the direct path; a quality plays the agent's HLS transcode through the
 * same pinned loopback proxy. Switching keeps the playback position, and a transcode that fails drops back to Original
 * at that position with a plain message.
 */
function VideoStream({ host, entry }: { host: Host; entry: Entry }) {
  const toast = useToast();
  const [src, setSrc] = useState<{ uri: string } | { error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [quality, setQuality] = useState<VideoQualityChoice>('original');
  const [startAt, setStartAt] = useState(0);
  // Mirrors startAt for the load effect, which reads it without depending on it.
  const startAtRef = useRef(0);
  const [health, setHealth] = useState<Pick<Health, 'features'> | null>(null);

  // The quality menu depends on what the agent advertises; a failed reading leaves only Original.
  useEffect(() => {
    let live = true;
    clientForHost(host)
      .then((c) => c.health())
      .then(
        (h) => live && setHealth(h),
        ignoreError('video quality health'),
      );
    return () => {
      live = false;
    };
  }, [host]);

  // Loads `next` from `position`: the source is reset and playback resumes there.
  const switchSource = useCallback((next: VideoQualityChoice, position: number | undefined) => {
    const resume = resumePosition(position);
    startAtRef.current = resume;
    setStartAt(resume);
    setSrc(null);
    setQuality(next);
  }, []);
  // Back to the direct source at `position`, telling the viewer why.
  const fallBackToOriginal = useCallback(
    (error: unknown, position: number | undefined) => {
      toast.error(t('qualityFellBack', { reason: transcodeErrorMessage(error) }));
      switchSource('original', position);
    },
    [toast, switchSource],
  );
  const pickQuality = (choice: VideoQualityChoice, position: number | undefined) => {
    if (choice === quality) return;
    switchSource(choice, position);
  };

  useEffect(() => {
    let live = true;
    const id = `v${hashKey(entry.path)}${quality}${attempt}`;
    const lease = leaseMediaProxy(mediaProxy, id, async () => {
      const client = await clientForHost(host);
      return quality === 'original' ? client.downloadSpec(entry.path) : client.streamSpec(entry.path, quality);
    });
    lease.uri.then(
      (uri) => live && setSrc({ uri }),
      (error) => {
        if (!live) return;
        if (quality === 'original') setSrc({ error });
        else fallBackToOriginal(error, startAtRef.current);
      },
    );
    return () => {
      live = false;
      lease.release();
    };
  }, [host, entry.path, attempt, quality, fallBackToOriginal]);

  if (src === null) return <PreviewLoading onDark message={t('preparingVideo')} />;
  if ('error' in src) {
    return (
      <PreviewError
        onDark
        message={t('couldNotPlayVideo', { error: humanizeError(src.error) })}
        onRetry={() => {
          setSrc(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  return (
    <VideoSurface
      uri={src.uri}
      startAt={startAt}
      computer={host.label}
      quality={quality}
      choices={qualityChoices(health)}
      onPickQuality={pickQuality}
      onStreamError={fallBackToOriginal}
    />
  );
}

/** Jumps a player to `seconds` (the player's documented way to seek is assigning currentTime). */
const seekTo = (p: VideoPlayer, seconds: number) => {
  p.currentTime = seconds;
};

/** The playing video with its native controls; the fullscreen button opens it turned to match the picture (landscape for a wide one). */
function VideoSurface({
  uri,
  startAt,
  computer,
  quality,
  choices,
  onPickQuality,
  onStreamError,
}: {
  uri: string;
  startAt: number;
  computer: string;
  quality: VideoQualityChoice;
  choices: VideoQualityChoice[];
  onPickQuality: (choice: VideoQualityChoice, position: number) => void;
  onStreamError: (error: unknown, position: number) => void;
}) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    useAudio.getState().pause();
    p.play();
  });
  // Continue from the position the previous source reached, once the new one can seek.
  useEffect(() => {
    if (startAt <= 0) return;
    if (player.status === 'readyToPlay') {
      seekTo(player, startAt);
      return;
    }
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status !== 'readyToPlay') return;
      seekTo(player, startAt);
      sub.remove();
    });
    return () => sub.remove();
  }, [player, startAt]);
  // A transcode the player cannot play is not a dead end: report it so the viewer returns to Original.
  useEffect(() => {
    if (quality === 'original') return;
    const sub = player.addListener('statusChange', ({ status, error }) => {
      if (status === 'error') onStreamError(error, player.currentTime > 0 ? player.currentTime : startAt);
    });
    return () => sub.remove();
  }, [player, quality, startAt, onStreamError]);
  const [picking, setPicking] = useState(false);
  const qualityName = (choice: VideoQualityChoice) => (choice === 'original' ? t('qualityOriginal') : choice);
  const [size, setSize] = useState<VideoSize | null>(player.videoTrack?.size ?? null);
  useEffect(() => {
    const sub = player.addListener('videoTrackChange', ({ videoTrack }) => setSize(videoTrack?.size ?? null));
    return () => sub.remove();
  }, [player]);
  return (
    <View style={{ flex: 1 }}>
      <VideoView player={player} style={{ flex: 1, backgroundColor: ON_DARK.canvas }} nativeControls contentFit="contain" fullscreenOptions={{ enable: true, orientation: fullscreenOrientationFor(size) }} />
      {choices.length > 1 && (
        <Pressable onPress={() => setPicking(true)} accessibilityLabel={t('videoQuality')} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs }}>
          <Text color={ON_DARK.inkSoft} style={LumenType.note}>
            {t('videoQualityChip', { quality: qualityName(quality) })}
          </Text>
          <ChevronDown size={18} color={ON_DARK.inkSoft} />
        </Pressable>
      )}
      <BottomSheet visible={picking} onClose={() => setPicking(false)}>
        <SheetHead title={t('videoQuality')} />
        <View style={{ paddingHorizontal: Spacing.md, paddingBottom: Spacing.md }}>
          <RadioCard
            options={choices.map((choice) => ({
              label: qualityName(choice),
              note: choice === 'original' ? t('qualityOriginalNote', { computer }) : choice === '480p' ? t('qualityLowNote') : t('qualityMediumNote'),
            }))}
            selectedIndex={choices.indexOf(quality)}
            onChange={(i) => {
              setPicking(false);
              onPickQuality(choices[i], player.currentTime);
            }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}

/** An audio page met while swiping: its name and one button that hands it to the app-wide player. */
export function AudioViewer({ host, entry, isCurrent }: { host: Host; entry: Entry; isCurrent: boolean }) {
  const mine = useAudio((s) => s.host?.id === host.id && s.queue[s.index]?.path === entry.path && s.mode !== 'closed');
  const playing = useAudio((s) => s.playing) && mine;
  const cover = useAudio((s) => s.cover);
  const press = () => {
    if (mine) useAudio.getState().toggle();
    else useAudio.getState().play(host, [entry], 0);
  };
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg, gap: Spacing.lg }}>
      <CoverArt uri={mine ? cover : null} size={168} radius={Radii.card} />
      <Text numberOfLines={2} style={[LumenType.title, { textAlign: 'center' }]}>{entry.name}</Text>
      <Button label={playing ? t('trPause') : t('playLabel')} onPress={press} disabled={!isCurrent} />
    </View>
  );
}
