import { create } from "zustand";
import { persist } from "zustand/middleware";

// Per-browser festive theme preferences. Hiding is remembered per season so
// next year's theme shows again even if this year's was switched off.
interface FestiveThemeStore {
  hiddenSeasonId: string | null;
  lastCelebratedOn: string | null;
  greetingSeenSeasonId: string | null;
  /** Theme to go back to after any festive theme. The name predates the New Year theme. */
  themeBeforeDiwali: string | null;
  /** Day the theme's opening show last played: Diwali fireworks or the New Year calendar. */
  lastFireworksOn: string | null;
  /** Whether snow can be brushed into snowballs in the New Year theme. */
  snowPlayEnabled: boolean;
  /** How much of each snow sculpture is built, from 0 to 1, keyed by shape. */
  sculptureProgress: Record<string, number>;
  /** Season in which the festive theme was switched on by default for this browser. */
  defaultAppliedSeasonId: string | null;
  setDecorationsHidden: (seasonId: string, hidden: boolean) => void;
  markCelebrated: (dateKey: string) => void;
  markGreetingSeen: (seasonId: string) => void;
  setThemeBeforeDiwali: (theme: string) => void;
  setLastFireworksOn: (dateKey: string | null) => void;
  markDefaultApplied: (seasonId: string) => void;
  setSnowPlayEnabled: (enabled: boolean) => void;
  setSculptureProgress: (shape: string, progress: number) => void;
}

export const useFestiveThemeStore = create<FestiveThemeStore>()(
  persist(
    (set) => ({
      hiddenSeasonId: null,
      lastCelebratedOn: null,
      greetingSeenSeasonId: null,
      themeBeforeDiwali: null,
      lastFireworksOn: null,
      defaultAppliedSeasonId: null,
      snowPlayEnabled: true,
      sculptureProgress: {},
      setDecorationsHidden: (seasonId, hidden) =>
        set({ hiddenSeasonId: hidden ? seasonId : null }),
      markCelebrated: (dateKey) => set({ lastCelebratedOn: dateKey }),
      markGreetingSeen: (seasonId) => set({ greetingSeenSeasonId: seasonId }),
      setThemeBeforeDiwali: (theme) => set({ themeBeforeDiwali: theme }),
      setLastFireworksOn: (dateKey) => set({ lastFireworksOn: dateKey }),
      markDefaultApplied: (seasonId) => set({ defaultAppliedSeasonId: seasonId }),
      setSnowPlayEnabled: (enabled) => set({ snowPlayEnabled: enabled }),
      setSculptureProgress: (shape, progress) =>
        set((state) => ({
          sculptureProgress: {
            ...state.sculptureProgress,
            [shape]: Math.min(1, Math.max(0, progress)),
          },
        })),
    }),
    { name: "festive-theme" },
  ),
);
