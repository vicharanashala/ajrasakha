import { useMemo } from "react";
import { getNewYearStage, toLocalDateKey } from "@/config/festive-season";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { NEW_YEAR_WISHES, getTimeOfDayGreeting, pickWishIndex } from "@/utils/festiveGreeting";
import { NewYearScene } from "./NewYearScene";

interface NewYearGreetingCardProps {
  newYear: number;
  animated: boolean;
}

// Personalised card for the season: greets the signed-in user by name and shows one
// wish per day, moving from Christmas to the New Year with the calendar.
export function NewYearGreetingCard({ newYear, animated }: NewYearGreetingCardProps) {
  // Reuses the cached /me response, so opening the card adds no request.
  const { data: user, isLoading } = useGetCurrentUser();

  const now = useMemo(() => new Date(), []);
  const firstName = user?.firstName?.trim();
  const greeting = {
    christmas: "Merry Christmas",
    eve: `See you in ${newYear}`,
    newyear: "Happy New Year",
  }[getNewYearStage(now)];

  const seed = `${user?._id ?? user?.email ?? "guest"}:${toLocalDateKey(now)}`;
  const wish = NEW_YEAR_WISHES[pickWishIndex(seed, NEW_YEAR_WISHES.length)];

  return (
    <>
      <div className="relative h-28 overflow-hidden border-b border-festive-accent/40">
        <NewYearScene animated={animated} />
      </div>

      <div className="px-5 pb-4 pt-4 text-center">
        <p className="text-[11px] font-semibold text-festive-ink">{getTimeOfDayGreeting(now)}</p>
        <p className="mt-1 font-['Berkshire_Swash',serif] text-[23px] leading-tight text-foreground">
          {isLoading ? (
            <span className="mx-auto block h-6 w-48 animate-pulse rounded bg-muted" />
          ) : (
            [greeting, firstName].filter(Boolean).join(", ")
          )}
        </p>
        <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">{wish}</p>
        <p className="mt-3 text-xs text-muted-foreground">
          Warm regards, <span className="font-semibold text-festive-ink">Review System Team</span>
        </p>
      </div>
    </>
  );
}
