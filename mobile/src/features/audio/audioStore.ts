import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { create } from 'zustand';

import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { fetchPreviewFile, MAX_AUDIO_PREVIEW_BYTES } from '../preview/previewFile';
import { coverUri } from './coverArt';

/** pill: the bar; left/right: the bubble in that corner; card: the full player; closed: stopped, Undo still offered. */
export type DockMode = 'pill' | 'left' | 'right' | 'card' | 'closed';

/** How long Undo is offered after the player is closed. */
export const UNDO_MS = 6000;

type AudioState = {
  host: Host | null;
  queue: Entry[];
  index: number;
  mode: DockMode;
  status: 'loading' | 'ready' | 'error';
  error: unknown;
  playing: boolean;
  position: number;
  duration: number;
  cover: string | null;
  play: (host: Host, queue: Entry[], index: number) => void;
  toggle: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  skip: (by: 1 | -1) => void;
  setMode: (mode: DockMode) => void;
  close: () => void;
  undo: () => void;
};

// One player for the whole app: it outlives the screens, so it is created and removed here.
let player: AudioPlayer | null = null;
let generation = 0;
// False once the owner pauses or closes, so a track that finishes loading afterwards stays silent.
let wantPlaying = false;
let cancelFetch: (() => void) | null = null;
let forget: ReturnType<typeof setTimeout> | undefined;

export const useAudio = create<AudioState>((set, get) => {
  const ensurePlayer = () => {
    if (player) return player;
    const created = createAudioPlayer(null, { updateInterval: 250 });
    created.addListener('playbackStatusUpdate', (s) => {
      if (get().status !== 'ready') return;
      set({ playing: s.playing, position: s.currentTime, duration: s.duration || 0 });
      if (s.didJustFinish && get().index < get().queue.length - 1) get().skip(1);
    });
    player = created;
    return created;
  };

  const load = () => {
    const { host, queue, index } = get();
    const entry = queue[index];
    if (!host || !entry) return;
    const mine = (generation += 1);
    cancelFetch?.();
    cancelFetch = null;
    player?.pause();
    wantPlaying = true;
    set({ status: 'loading', error: null, playing: false, position: 0, duration: 0, cover: null });
    fetchPreviewFile(host, entry, MAX_AUDIO_PREVIEW_BYTES, (c) => (cancelFetch = c)).then(
      (uri) => {
        if (mine !== generation) return;
        const p = ensurePlayer();
        p.replace({ uri });
        set({ status: 'ready', playing: wantPlaying, cover: coverUri(uri) });
        if (wantPlaying) p.play();
      },
      (error) => {
        if (mine === generation) set({ status: 'error', error });
      },
    );
  };

  return {
    host: null,
    queue: [],
    index: 0,
    mode: 'pill',
    status: 'loading',
    error: null,
    playing: false,
    position: 0,
    duration: 0,
    cover: null,
    play: (host, queue, index) => {
      clearTimeout(forget);
      set({ host, queue, index, mode: 'pill' });
      load();
    },
    toggle: () => {
      const { status, playing, position, duration } = get();
      if (status === 'error') return load();
      if (status !== 'ready' || !player) return;
      if (playing) return get().pause();
      if (duration > 0 && position >= duration - 0.25) void player.seekTo(0);
      player.play();
      set({ playing: true });
    },
    pause: () => {
      wantPlaying = false;
      player?.pause();
      set({ playing: false });
    },
    seek: (seconds) => {
      const { duration } = get();
      if (!player || duration <= 0) return;
      const to = Math.min(Math.max(seconds, 0), duration);
      void player.seekTo(to);
      set({ position: to });
    },
    skip: (by) => {
      const { queue, index } = get();
      if (queue.length === 0) return;
      set({ index: (index + by + queue.length) % queue.length });
      load();
    },
    setMode: (mode) => set({ mode }),
    close: () => {
      get().pause();
      set({ mode: 'closed' });
      clearTimeout(forget);
      forget = setTimeout(() => {
        generation += 1;
        cancelFetch?.();
        cancelFetch = null;
        player?.remove();
        player = null;
        set({ host: null, queue: [], index: 0, cover: null });
      }, UNDO_MS);
    },
    undo: () => {
      clearTimeout(forget);
      set({ mode: 'pill' });
    },
  };
});
