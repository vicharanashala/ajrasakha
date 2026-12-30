import { DIWALI_THEME } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { DiwaliLightString } from "./DiwaliLightString";
import { NewYearHeaderTrim } from "./newyear/NewYearHeaderTrim";

// Decoration along the bottom edge of the header for the running festive season.
export function FestiveHeaderTrim() {
  const { season } = useFestiveSeason();
  if (!season) return null;

  return season.theme === DIWALI_THEME ? <DiwaliLightString /> : <NewYearHeaderTrim />;
}
