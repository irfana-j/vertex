import { create } from 'zustand'

// Light/dark is a per-browser display preference, not app data — same
// reasoning as lib/env.ts's QA-V1/QA-V2 choice: remembered in localStorage,
// never round-tripped to the backend. Toggling just flips data-theme on
// <html>, which is all index.css's [data-theme='dark'] block needs to
// re-theme every page (same variable names, new values).
export type ThemeMode = 'light' | 'dark'

const STORAGE_KEY = 'vertex.theme'

function readStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light'
  return window.localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'
}

function applyTheme(mode: ThemeMode) {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', mode)
}

interface ThemeState {
  mode: ThemeMode
  toggle: () => void
  setMode: (mode: ThemeMode) => void
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  mode: readStoredTheme(),
  toggle: () => {
    const next: ThemeMode = get().mode === 'dark' ? 'light' : 'dark'
    get().setMode(next)
  },
  setMode: (mode) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, mode)
    applyTheme(mode)
    set({ mode })
  },
}))

// Applied once at module load (before React even renders) so there's no
// flash of the wrong theme on a dark-mode user's first paint.
applyTheme(readStoredTheme())
