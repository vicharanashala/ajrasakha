"use client";

import React, { useEffect } from "react";
import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { DIWALI_THEME, type ActiveSeason } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { DiyaIcon } from "@/components/festive/DiyaIcon";
import { SantaIcon } from "@/components/festive/newyear/SantaFigure";
import { ThemeToggleHint } from "@/components/festive/newyear/ThemeToggleHint";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";

const toggleButtonClassName = "h-10 w-10 px-0 me-3 hover:bg-gray-200 ml-1";

// One-click light and dark switch, used outside the festive season.
const LightDarkToggle = () => {
  const { theme, setTheme } = useTheme();

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      className={toggleButtonClassName}
    >
      <Sun className="h-5 w-5 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
      <Moon className="absolute h-5 w-5 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
      <span className="sr-only">Toggle theme</span>
    </Button>
  );
};

// Theme menu shown during the festive season, adding the season's theme to light and dark.
const FestiveThemeMenu = ({ season }: { season: ActiveSeason }) => {
  const { theme, setTheme, isFestiveTheme, applyFestiveTheme } = useFestiveTheme();
  const isDiwaliSeason = season.theme === DIWALI_THEME;
  const SeasonIcon = isDiwaliSeason ? DiyaIcon : SantaIcon;

  const isHintSeen = useFestiveThemeStore((state) => state.themeHintSeenSeasonId === season.id);
  const markThemeHintSeen = useFestiveThemeStore((state) => state.markThemeHintSeen);
  const showsHint = season.phase !== undefined && !isHintSeen;
  const dismissHint = () => markThemeHintSeen(season.id);

  // The festive theme goes through applyFestiveTheme so the previous theme can be restored later.
  const handleThemeChange = (value: string) => {
    if (value === season.theme) applyFestiveTheme();
    else setTheme(value);
  };

  return (
    <span className="relative inline-flex">
    <DropdownMenu onOpenChange={(open) => open && showsHint && dismissHint()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn(toggleButtonClassName, showsHint && "ring-2 ring-ny-berry")}
          aria-label="Change theme"
        >
          {isFestiveTheme ? (
            <SeasonIcon className="size-7" />
          ) : theme === "dark" ? (
            <Moon className="h-5 w-5" />
          ) : (
            <Sun className="h-5 w-5" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={handleThemeChange}>
          <DropdownMenuRadioItem value="light" className="cursor-pointer">
            <Sun aria-hidden="true" />
            Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark" className="cursor-pointer">
            <Moon aria-hidden="true" />
            Dark
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioItem value={season.theme} className="cursor-pointer">
            <SeasonIcon className="size-4" />
            {season.name}
            <span
              className={cn(
                "ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                isDiwaliSeason ? "bg-diwali-gold/15 text-diwali-ink" : "bg-ny-berry/15 text-ny-ink",
              )}
            >
              Festive
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    {showsHint && <ThemeToggleHint themeName={season.name} onDismiss={dismissHint} />}
    </span>
  );
};

export const ThemeToggleCompact = () => {
  const { season } = useFestiveSeason();
  const [mounted, setMounted] = React.useState(false);

  useEffect(() => setMounted(true), []);

  if (!mounted) return null;

  return season ? <FestiveThemeMenu season={season} /> : <LightDarkToggle />;
};
