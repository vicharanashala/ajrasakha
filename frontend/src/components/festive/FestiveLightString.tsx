import { NEW_YEAR_THEME } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { DiwaliLightString } from "./DiwaliLightString";
import { NewYearGarland } from "./NewYearGarland";

// Hangs the current season's decoration below the header, or nothing outside a season.
export function FestiveLightString() {
  const { season } = useFestiveSeason();
  if (!season) return null;
  return season.theme === NEW_YEAR_THEME ? <NewYearGarland /> : <DiwaliLightString />;
}
