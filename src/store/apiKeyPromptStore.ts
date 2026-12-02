import { create } from 'zustand';

/** Lightweight global switch used to open the API keys panel from anywhere (banners, errors). */
interface ApiKeyPromptState {
  open: boolean;
  /** Provider to highlight when the panel opens (e.g. the one named in a 402 error). */
  provider: 'openai' | 'elevenlabs' | null;
  /** Bumped after a key is saved/removed so status hooks refetch. */
  version: number;
  openPanel: (provider?: 'openai' | 'elevenlabs' | null) => void;
  closePanel: () => void;
  bumpVersion: () => void;
}

export const useApiKeyPromptStore = create<ApiKeyPromptState>((set) => ({
  open: false,
  provider: null,
  version: 0,
  openPanel: (provider = null) => set({ open: true, provider }),
  closePanel: () => set({ open: false }),
  bumpVersion: () => set((s) => ({ version: s.version + 1 })),
}));
