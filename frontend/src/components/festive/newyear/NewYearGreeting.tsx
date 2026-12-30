import { useId, useSyncExternalStore } from "react";
import { Label } from "@/components/atoms/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/atoms/popover";
import { Switch } from "@/components/atoms/switch";
import { NEW_YEAR, NEW_YEAR_STARTS_AT } from "@/config/festive-season";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { NEW_YEAR_COPY, splitCountdown } from "@/utils/festiveGreeting";
import { subscribeToSeconds } from "@/utils/secondsClock";
import { cn } from "@/lib/utils";
import { SantaFigure, SantaIcon } from "./SantaFigure";

const switchClassName = "data-[state=checked]:bg-ny-berry data-[state=checked]:border-ny-berry";
const pad = (value: number) => String(value).padStart(2, "0");

// Seconds left until midnight IST on 1 January, updated every second.
function useSecondsToNewYear() {
  return useSyncExternalStore(subscribeToSeconds, () =>
    Math.max(0, Math.ceil((NEW_YEAR_STARTS_AT - Date.now()) / 1000)),
  );
}

// Second line of the header chip: the time left on 31 December, a welcome on 1 January.
function ChipSubtitle({ isGoodbye }: { isGoodbye: boolean }) {
  const { hours, minutes } = splitCountdown(useSecondsToNewYear());
  return <>{isGoodbye ? `${hours}h ${pad(minutes)}m left this year` : `Welcome to ${NEW_YEAR}`}</>;
}

function CountdownTiles() {
  const { hours, minutes, seconds } = splitCountdown(useSecondsToNewYear());
  const tiles = [
    { label: "hours", value: String(hours) },
    { label: "minutes", value: pad(minutes) },
    { label: "seconds", value: pad(seconds) },
  ];

  return (
    <div role="timer" aria-label="Time left this year" className="mt-3 grid grid-cols-3 gap-2">
      {tiles.map(({ label, value }) => (
        <div key={label} className="rounded-lg bg-muted py-2 text-xs text-muted-foreground">
          <span className="ny-display block text-2xl leading-none text-ny-ink tabular-nums">{value}</span>
          {label}
        </div>
      ))}
    </div>
  );
}

// Header chip for 31 December and 1 January. Opens a greeting card with switches for
// the theme and its decorations.
export function NewYearGreeting({ className }: { className?: string }) {
  const themeSwitchId = useId();
  const decorationsSwitchId = useId();
  const { season, decorationsEnabled, setDecorationsEnabled } = useFestiveSeason();
  const { isNewYearTheme, applyFestiveTheme, leaveFestiveTheme } = useFestiveTheme();
  // Reuses the cached /me response, so opening the card adds no request.
  const { data: user } = useGetCurrentUser();

  if (!season?.phase) return null;
  const isGoodbye = season.phase === "yearend";
  const copy = NEW_YEAR_COPY[season.phase];
  const firstName = user?.firstName?.trim();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Open ${season.name} greeting`}
          className={cn(
            "inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-ny-berry/30 bg-ny-berry/5 pl-1.5 pr-3 text-left transition-colors",
            "hover:bg-ny-berry/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            className,
          )}
        >
          <SantaIcon className="h-9 w-7" />
          <span className="hidden flex-col leading-none xl:flex">
            <span className="ny-display whitespace-nowrap text-[15px] text-ny-ink">{copy.chip}</span>
            <span className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">
              <ChipSubtitle isGoodbye={isGoodbye} />
            </span>
          </span>
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" sideOffset={10} className="w-88 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl p-0 shadow-xl">
        <div className="ny-card-hero">
          {!isGoodbye && <span aria-hidden="true" className="ny-numeral">{NEW_YEAR}</span>}
          <SantaFigure animated={false} showsNextYear={isGoodbye} className={cn(isGoodbye && "ny-hero-centred")} />
        </div>

        <div className="px-5 pb-4 pt-3 text-center">
          <p className="ny-display text-[22px] leading-tight text-foreground">
            {firstName ? `${copy.cardTitle}, ${firstName}` : copy.cardTitle}
          </p>
          {isGoodbye && <CountdownTiles />}
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{copy.card}</p>
          <p className="mt-3 text-xs text-muted-foreground">
            Warm regards, <span className="font-semibold text-foreground">Review System Team</span>
          </p>
        </div>

        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <Label htmlFor={themeSwitchId} className="text-sm font-medium">{season.name} theme</Label>
          <Switch
            id={themeSwitchId}
            checked={isNewYearTheme}
            onCheckedChange={(checked) => (checked ? applyFestiveTheme() : leaveFestiveTheme())}
            className={switchClassName}
          />
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <Label htmlFor={decorationsSwitchId} className="text-sm font-medium">Show snow and lights</Label>
          <Switch
            id={decorationsSwitchId}
            checked={decorationsEnabled}
            onCheckedChange={setDecorationsEnabled}
            className={switchClassName}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
