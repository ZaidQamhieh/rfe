import { create } from 'zustand';

import type { Health } from '../core/api/models';
import type { Host } from '../core/models/host';

/** Port of home_state.dart ActiveHost: which host the Files tab shows, and where. */
type ActiveHost = { host: Host; health: Health | null; rootPath?: string; initialPath?: string };

type State = {
  active: ActiveHost | null;
  setActive(a: ActiveHost | null): void;
  /** Clears the active host when it is the computer with this id. */
  clearActiveIfHost(hostId: string): void;
};

export const useActiveHost = create<State>((set) => ({
  active: null,
  setActive: (active) => set({ active }),
  clearActiveIfHost: (hostId) => set((s) => (s.active?.host.id === hostId ? { active: null } : s)),
}));
