import type { ComponentType } from "react";
import { DIWALI_THEME, NEW_YEAR_THEME, type FestiveThemeName } from "@/config/festive-season";
import { DiyaIcon } from "./DiyaIcon";
import { NewYearTreeIcon } from "./NewYearTreeIcon";

interface FestiveSeasonLook {
  /** Name shown in the theme menu and on the theme switch. */
  themeLabel: string;
  themeDescription: string;
  decorationsLabel: string;
  Icon: ComponentType<{ className?: string; animated?: boolean }>;
  /** Sets the --festive-* colours used by the greeting and the theme menu. */
  className: string;
}

export const FESTIVE_SEASON_LOOKS: Record<FestiveThemeName, FestiveSeasonLook> = {
  [DIWALI_THEME]: {
    themeLabel: "Diwali",
    themeDescription: "Festive colours, fireworks and lights",
    decorationsLabel: "Show festive lights",
    Icon: DiyaIcon,
    className: "season-diwali",
  },
  [NEW_YEAR_THEME]: {
    themeLabel: "Christmas",
    themeDescription: "Pine green, snow and the New Year calendar",
    decorationsLabel: "Show snow, Santa and animations",
    Icon: NewYearTreeIcon,
    className: "season-newyear",
  },
};
