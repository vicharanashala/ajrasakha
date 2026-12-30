import { useCallback } from "react";
import { useTheme } from "next-themes";
import {
  DIWALI_THEME,
  NEW_YEAR_THEME,
  isFestiveThemeName,
} from "@/config/festive-season";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { useFestiveSeason } from "./useFestiveSeason";

const FALLBACK_THEME = "dark";

// Switches into and out of the season's festive theme with its decorations on,
// returning users to the theme they had before when they leave.
export function useFestiveTheme() {
  const { theme, setTheme } = useTheme();
  const { season, setDecorationsEnabled } = useFestiveSeason();
  const themeBefore = useFestiveThemeStore((state) => state.themeBeforeDiwali);
  const setThemeBefore = useFestiveThemeStore((state) => state.setThemeBeforeDiwali);
  const setLastFireworksOn = useFestiveThemeStore((state) => state.setLastFireworksOn);
  const setOpeningSeenKey = useFestiveThemeStore((state) => state.setOpeningSeenKey);

  const isFestiveTheme = isFestiveThemeName(theme);
  const seasonTheme = season?.theme;

  const applyFestiveTheme = useCallback(
    () => {
      if (!seasonTheme) return;
      if (theme && !isFestiveThemeName(theme)) setThemeBefore(theme);
      // The theme is meant to be seen with its lights, so switch them back on.
      setDecorationsEnabled(true);
      // Clearing these lets the fireworks or the opening play for this fresh switch.
      setLastFireworksOn(null);
      setOpeningSeenKey(null);
      setTheme(seasonTheme);
    },
    [
      theme,
      seasonTheme,
      setTheme,
      setThemeBefore,
      setLastFireworksOn,
      setOpeningSeenKey,
      setDecorationsEnabled,
    ],
  );

  const leaveFestiveTheme = useCallback(() => {
    setTheme(themeBefore ?? FALLBACK_THEME);
  }, [themeBefore, setTheme]);

  return {
    theme,
    setTheme,
    isFestiveTheme,
    isDiwaliTheme: theme === DIWALI_THEME,
    isNewYearTheme: theme === NEW_YEAR_THEME,
    applyFestiveTheme,
    leaveFestiveTheme,
  };
}
