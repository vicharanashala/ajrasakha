import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/atoms/popover";
import { Switch } from "@/components/atoms/switch";
import { Label } from "@/components/atoms/label";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import {
  NEW_YEAR_THEME,
  getNewYearStage,
  welcomedYear,
  type FestiveSeason,
} from "@/config/festive-season";
import { getTimeUntilNewYear } from "@/utils/festiveGreeting";
import { cn } from "@/lib/utils";
import { DiwaliGreetingCard } from "./DiwaliGreetingCard";
import { NewYearGreetingCard } from "./NewYearGreetingCard";
import { FESTIVE_SEASON_LOOKS } from "./festiveSeasonLook";

const CLOCK_REFRESH_MS = 20_000;

// The two lines on the chip. During the New Year season they follow the calendar, with
// a countdown on 31 December that turns into the New Year greeting at midnight.
function getChipText(season: FestiveSeason, now: Date): { title: string; subtitle: string } {
  if (season.theme !== NEW_YEAR_THEME) {
    return { title: `Happy ${season.name}`, subtitle: "Festival of Lights" };
  }
  const newYear = welcomedYear(season);
  const stage = getNewYearStage(now);
  if (stage === "newyear") return { title: "Happy New Year", subtitle: `Welcome to ${newYear}` };
  if (stage === "eve") {
    return { title: `Hello ${newYear}, soon`, subtitle: `${getTimeUntilNewYear(now)} to go` };
  }
  return { title: "Merry Christmas", subtitle: `and a happy ${newYear}` };
}

// Header greeting chip for the festive season. Opens a card with switches for the
// season's theme and decorations, and shows an unread dot until first opened.
export function FestiveGreeting({ className }: { className?: string }) {
  const switchId = useId();
  const themeSwitchId = useId();
  const snowSwitchId = useId();
  const { isSeasonTheme, applySeasonTheme, leaveFestiveTheme } = useFestiveTheme();
  const { season, decorationsEnabled, setDecorationsEnabled } = useFestiveSeason();
  const greetingSeenSeasonId = useFestiveThemeStore((state) => state.greetingSeenSeasonId);
  const markGreetingSeen = useFestiveThemeStore((state) => state.markGreetingSeen);
  const snowPlayEnabled = useFestiveThemeStore((state) => state.snowPlayEnabled);
  const setSnowPlayEnabled = useFestiveThemeStore((state) => state.setSnowPlayEnabled);

  const isNewYearSeason = season?.theme === NEW_YEAR_THEME;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!isNewYearSeason) return;
    const timer = window.setInterval(() => setNow(new Date()), CLOCK_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isNewYearSeason]);

  if (!season) return null;
  const hasSeenGreeting = greetingSeenSeasonId === season.id;
  const look = FESTIVE_SEASON_LOOKS[season.theme];
  const { title, subtitle } = getChipText(season, now);

  return (
    <span className={cn("inline-flex items-center gap-2", look.className, className)}>
      <span
        aria-hidden="true"
        className="h-7 w-px bg-gradient-to-b from-transparent via-festive-accent/70 to-transparent"
      />
      <Popover onOpenChange={(open) => open && markGreetingSeen(season.id)}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Open ${season.name} greeting`}
            title={`Open ${season.name} greeting`}
            className={cn(
              "group relative inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border pl-2 pr-2.5",
              "transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              // Prominent chip until first opened, then it settles into a quiet header element.
              hasSeenGreeting
                ? "border-transparent hover:bg-festive-accent/10 data-[state=open]:bg-festive-accent/10"
                : [
                    "border-festive-accent/35 bg-festive-accent/5 shadow-sm",
                    "hover:-translate-y-px hover:border-festive-accent/70 hover:bg-festive-accent/15 hover:shadow-md",
                    "active:translate-y-0 data-[state=open]:border-festive-accent/70 data-[state=open]:bg-festive-accent/15",
                  ],
            )}
          >
            <look.Icon
              className="h-6 w-6 transition-transform duration-300 group-hover:-translate-y-0.5"
              animated={decorationsEnabled}
            />
            <span className="hidden xl:flex flex-col items-start leading-none">
              <span
                className={cn(
                  isNewYearSeason
                    ? "font-['Berkshire_Swash',serif] text-[16px]"
                    : "font-['Newsreader',serif] text-[15px] font-medium italic",
                  "whitespace-nowrap text-festive-ink",
                  decorationsEnabled && !isNewYearSeason && "diwali-shimmer-text",
                )}
              >
                {title}
              </span>
              <span
                className={cn(
                  "mt-1 whitespace-nowrap text-muted-foreground",
                  isNewYearSeason
                    ? "text-[11px] tabular-nums"
                    : "text-[9px] font-medium uppercase tracking-[0.2em]",
                )}
              >
                {subtitle}
              </span>
            </span>
            {/* Chevron and unread dot invite the first click, then step aside. */}
            {!hasSeenGreeting && (
              <ChevronDown
                aria-hidden="true"
                className="h-3.5 w-3.5 text-festive-ink/70 transition-transform duration-200 group-hover:text-festive-ink group-data-[state=open]:rotate-180"
              />
            )}
            {!hasSeenGreeting && (
              <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full rounded-full bg-festive-strong opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full border border-background bg-festive-strong" />
              </span>
            )}
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          sideOffset={10}
          className={cn(
            "w-80 overflow-hidden rounded-xl border-festive-accent/30 p-0 shadow-xl",
            !isNewYearSeason && "font-['Manrope',sans-serif]",
            look.className,
          )}
        >
          {isNewYearSeason ? (
            <NewYearGreetingCard newYear={welcomedYear(season)} animated={decorationsEnabled} />
          ) : (
            <DiwaliGreetingCard seasonName={season.name} animated={decorationsEnabled} />
          )}

          <div className="flex items-center justify-between gap-3 border-t border-festive-accent/20 bg-festive-accent/5 px-5 pt-3 pb-2">
            <Label htmlFor={themeSwitchId} className="flex-col items-start gap-0.5 text-xs font-medium text-foreground/80">
              {look.themeLabel} theme
              <span className="text-[11px] font-normal text-muted-foreground">
                {look.themeDescription}
              </span>
            </Label>
            <Switch
              id={themeSwitchId}
              checked={isSeasonTheme}
              onCheckedChange={(checked) => (checked ? applySeasonTheme() : leaveFestiveTheme())}
              className="data-[state=checked]:bg-festive-strong data-[state=checked]:border-festive-strong"
            />
          </div>
          <div className="flex items-center justify-between gap-3 bg-festive-accent/5 px-5 pt-2 pb-3">
            <Label htmlFor={switchId} className="text-xs font-medium text-foreground/80">
              {look.decorationsLabel}
            </Label>
            <Switch
              id={switchId}
              checked={decorationsEnabled}
              onCheckedChange={setDecorationsEnabled}
              className="data-[state=checked]:bg-festive-strong data-[state=checked]:border-festive-strong"
            />
          </div>
          {isNewYearSeason && (
            <div className="flex items-center justify-between gap-3 bg-festive-accent/5 px-5 pb-3">
              <Label htmlFor={snowSwitchId} className="text-xs font-medium text-foreground/80">
                Snowballs and sculptures
              </Label>
              <Switch
                id={snowSwitchId}
                checked={snowPlayEnabled}
                disabled={!decorationsEnabled}
                onCheckedChange={setSnowPlayEnabled}
                className="data-[state=checked]:bg-festive-strong data-[state=checked]:border-festive-strong"
              />
            </div>
          )}
        </PopoverContent>
      </Popover>
    </span>
  );
}
