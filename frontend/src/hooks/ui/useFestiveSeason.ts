import { useCallback, useSyncExternalStore } from "react";
import { env } from "@/config/env";
import {
  getActiveFestiveSeason,
  parseFestiveThemeMode,
} from "@/config/festive-season";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { subscribeToSeconds } from "@/utils/secondsClock";

const ENV_MODE = parseFestiveThemeMode(env.festiveTheme());

// Resolves the active festive season and whether this user wants its decorations shown.
// The season is re-checked every second, so open tabs change over at midnight on their
// own. Components only re-render when the season actually changes.
export function useFestiveSeason() {
  const season = useSyncExternalStore(subscribeToSeconds, () =>
    getActiveFestiveSeason(new Date(), ENV_MODE),
  );
  const hiddenSeasonId = useFestiveThemeStore((state) => state.hiddenSeasonId);
  const setDecorationsHidden = useFestiveThemeStore((state) => state.setDecorationsHidden);

  const decorationsEnabled = season !== null && hiddenSeasonId !== season.id;

  const setDecorationsEnabled = useCallback(
    (enabled: boolean) => {
      if (season) setDecorationsHidden(season.id, !enabled);
    },
    [season, setDecorationsHidden],
  );

  return { season, decorationsEnabled, setDecorationsEnabled };
}
