import { useCallback } from "react";
import { useTheme } from "next-themes";
import { DIWALI_THEME, NEW_YEAR_THEME, isFestiveThemeName } from "@/config/festive-season";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { useFestiveSeason } from "./useFestiveSeason";

const FALLBACK_THEME = "dark";

// Switches into and out of the current season's theme with its decorations on,
// returning users to the theme they had before when they leave.
export function useFestiveTheme() {
  const { theme, setTheme } = useTheme();
  const { season, setDecorationsEnabled } = useFestiveSeason();
  const themeBeforeFestive = useFestiveThemeStore((state) => state.themeBeforeDiwali);
  const setThemeBeforeFestive = useFestiveThemeStore((state) => state.setThemeBeforeDiwali);
  const setLastShowOn = useFestiveThemeStore((state) => state.setLastFireworksOn);

  const seasonTheme = season?.theme ?? null;

  const applySeasonTheme = useCallback(() => {
    if (!seasonTheme) return;
    if (theme && !isFestiveThemeName(theme)) setThemeBeforeFestive(theme);
    // The theme is meant to be seen with its decorations, so switch them back on.
    setDecorationsEnabled(true);
    // Clearing the date lets the opening show play for this fresh switch.
    setLastShowOn(null);
    setTheme(seasonTheme);
  }, [seasonTheme, theme, setTheme, setThemeBeforeFestive, setLastShowOn, setDecorationsEnabled]);

  const leaveFestiveTheme = useCallback(() => {
    setTheme(themeBeforeFestive ?? FALLBACK_THEME);
  }, [themeBeforeFestive, setTheme]);

  return {
    theme,
    setTheme,
    isFestiveTheme: isFestiveThemeName(theme),
    isSeasonTheme: seasonTheme !== null && theme === seasonTheme,
    isDiwaliTheme: theme === DIWALI_THEME,
    isNewYearTheme: theme === NEW_YEAR_THEME,
    applySeasonTheme,
    leaveFestiveTheme,
  };
}
