import { DIWALI_THEME } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { DiwaliGreeting } from "./DiwaliGreeting";
import { NewYearGreeting } from "./newyear/NewYearGreeting";

// Header greeting for whichever festive season is running.
export function FestiveGreeting({ className }: { className?: string }) {
  const { season } = useFestiveSeason();
  if (!season) return null;

  return season.theme === DIWALI_THEME ? (
    <DiwaliGreeting className={className} />
  ) : (
    <NewYearGreeting className={className} />
  );
}
