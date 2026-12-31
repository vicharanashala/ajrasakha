import { useEffect } from "react";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";

// Keeps the theme in step with the festive season: the season's theme is switched on
// by default once per season, any theme the user picks afterwards is respected, and
// everyone returns to their previous theme once the season is over.
export function FestiveThemeGuard() {
  const { season } = useFestiveSeason();
  const { isFestiveTheme, isSeasonTheme, applySeasonTheme, leaveFestiveTheme } = useFestiveTheme();

  useEffect(() => {
    if (!season) return;
    // Read the store directly so marking the season does not re-run this effect.
    const { defaultAppliedSeasonId, markDefaultApplied } = useFestiveThemeStore.getState();
    if (defaultAppliedSeasonId === season.id) return;

    markDefaultApplied(season.id);
    if (!isSeasonTheme) applySeasonTheme();
  }, [season, isSeasonTheme, applySeasonTheme]);

  useEffect(() => {
    if (isFestiveTheme && !season) leaveFestiveTheme();
  }, [isFestiveTheme, season, leaveFestiveTheme]);

  return null;
}
