/** next-themes value for the Diwali theme. It builds on the light palette. */
export const DIWALI_THEME = "diwali";
/** next-themes value for the Christmas and New Year theme. It builds on the dark palette. */
export const NEW_YEAR_THEME = "newyear";

export type FestiveThemeName = typeof DIWALI_THEME | typeof NEW_YEAR_THEME;

export interface FestiveSeason {
  id: string;
  name: string;
  /** The theme that goes with this season. */
  theme: FestiveThemeName;
  /** First day of the season, inclusive, as a local YYYY-MM-DD date. */
  startsOn: string;
  /** Last day of the season, inclusive, as a local YYYY-MM-DD date. */
  endsOn: string;
}

/** "auto" follows the calendar, "off" disables the themes, a theme name forces it on for previews. */
export type FestiveThemeMode = "auto" | "off" | FestiveThemeName;

// Diwali follows the lunar calendar, so each year is listed explicitly, in date order.
// Each window starts on Dhanteras (two days before Lakshmi Puja) and ends four days
// after Lakshmi Puja, covering Bhai Dooj. Lakshmi Puja dates were checked against
// Drik Panchang, Dekho Panchang and AstroSage. Add the next year before this list runs out.
export const DIWALI_SEASONS: readonly FestiveSeason[] = [
  { id: "diwali-2026", name: "Diwali", theme: DIWALI_THEME, startsOn: "2026-11-06", endsOn: "2026-11-12" }, // Lakshmi Puja 8 Nov
  { id: "diwali-2027", name: "Diwali", theme: DIWALI_THEME, startsOn: "2027-10-27", endsOn: "2027-11-02" }, // Lakshmi Puja 29 Oct
  { id: "diwali-2028", name: "Diwali", theme: DIWALI_THEME, startsOn: "2028-10-15", endsOn: "2028-10-21" }, // Lakshmi Puja 17 Oct
  { id: "diwali-2029", name: "Diwali", theme: DIWALI_THEME, startsOn: "2029-11-03", endsOn: "2029-11-09" }, // Lakshmi Puja 5 Nov
  { id: "diwali-2030", name: "Diwali", theme: DIWALI_THEME, startsOn: "2030-10-24", endsOn: "2030-10-30" }, // Lakshmi Puja 26 Oct
  { id: "diwali-2031", name: "Diwali", theme: DIWALI_THEME, startsOn: "2031-11-12", endsOn: "2031-11-18" }, // Lakshmi Puja 14 Nov
];

const CHRISTMAS_DAY = 25;
const NEW_YEAR_LAST_DAY = 3;

// Builds the season that welcomes the given year: 25 December to 3 January.
export function newYearSeasonFor(year: number): FestiveSeason {
  return {
    id: `newyear-${year}`,
    name: "Christmas and New Year",
    theme: NEW_YEAR_THEME,
    startsOn: `${year - 1}-12-${CHRISTMAS_DAY}`,
    endsOn: `${year}-01-0${NEW_YEAR_LAST_DAY}`,
  };
}

// The year a New Year season welcomes, such as 2027 for 25 Dec 2026 to 3 Jan 2027.
export function welcomedYear(season: FestiveSeason): number {
  return Number(season.endsOn.slice(0, 4));
}

export type NewYearStage = "christmas" | "eve" | "newyear";

// Where we are in the season, which decides the greeting shown.
export function getNewYearStage(now: Date): NewYearStage {
  if (now.getMonth() === 0) return "newyear";
  return now.getMonth() === 11 && now.getDate() === 31 ? "eve" : "christmas";
}

// Tells whether a stored next-themes value is one of the festive themes.
export function isFestiveThemeName(theme: string | undefined): theme is FestiveThemeName {
  return theme === DIWALI_THEME || theme === NEW_YEAR_THEME;
}

// Formats a date as YYYY-MM-DD in the user's local time zone.
export function toLocalDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Normalises the raw env value, treating anything unknown as "auto".
export function parseFestiveThemeMode(value: string | undefined): FestiveThemeMode {
  const normalised = value?.trim().toLowerCase();
  return normalised === "off" || isFestiveThemeName(normalised) ? normalised : "auto";
}

// Returns the festive season active on the given date, honouring the env override.
export function getActiveFestiveSeason(
  now: Date,
  mode: FestiveThemeMode,
): FestiveSeason | null {
  if (mode === "off") return null;

  const today = toLocalDateKey(now);
  const isActive = (season: FestiveSeason) => today >= season.startsOn && today <= season.endsOn;
  const diwali = DIWALI_SEASONS.find(isActive);
  // The season spans two calendar years, so both the coming and the current year are checked.
  const newYear = [now.getFullYear() + 1, now.getFullYear()].map(newYearSeasonFor).find(isActive);

  if (mode === DIWALI_THEME) return diwali ?? DIWALI_SEASONS.at(-1) ?? null;
  if (mode === NEW_YEAR_THEME) return newYear ?? newYearSeasonFor(now.getFullYear() + 1);
  return diwali ?? newYear ?? null;
}
