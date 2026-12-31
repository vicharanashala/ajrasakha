import { Suspense, lazy } from "react";
import { NEW_YEAR_THEME, welcomedYear } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { DiwaliCelebration } from "./DiwaliCelebration";
import { DiwaliThemeDecorations } from "./DiwaliThemeDecorations";

// Fetched only in season, so the rest of the year carries none of its code.
const NewYearDecorations = lazy(() => import("./NewYearDecorations"));

// Page-wide decorations for whichever festive theme is showing.
export function FestiveDecorations() {
  const { season, decorationsEnabled } = useFestiveSeason();
  const { isNewYearTheme } = useFestiveTheme();
  const showNewYear = season?.theme === NEW_YEAR_THEME && isNewYearTheme && decorationsEnabled;

  return (
    <>
      <DiwaliCelebration />
      <DiwaliThemeDecorations />
      {showNewYear && (
        <Suspense fallback={null}>
          <NewYearDecorations newYear={welcomedYear(season)} />
        </Suspense>
      )}
    </>
  );
}
