export interface FestiveSeason {
  id: string;
  name: string;
  /** First day of the season, inclusive, as a local YYYY-MM-DD date. */
  startsOn: string;
  /** Last day of the season, inclusive, as a local YYYY-MM-DD date. */
  endsOn: string;
  /** next-themes value switched on during the season. */
  theme: FestiveThemeName;
  /** Set only for the New Year season, which changes at midnight on 1 January. */
  phase?: NewYearPhase;
}

/** "yearend" says goodbye to the old year, "newyear" welcomes the new one. */
export type NewYearPhase = "yearend" | "newyear";

/** next-themes value for the festive theme. It builds on the light palette. */
export const DIWALI_THEME = "diwali";

/** next-themes value for the year end and New Year theme. It builds on the light palette. */
export const NEW_YEAR_THEME = "newyear";

export type FestiveThemeName = typeof DIWALI_THEME | typeof NEW_YEAR_THEME;

// Tells whether a theme value is one of the festive themes.
export function isFestiveThemeName(theme: string | undefined): theme is FestiveThemeName {
  return theme === DIWALI_THEME || theme === NEW_YEAR_THEME;
}

/** "auto" follows the calendar, "off" disables the theme, the rest force one on for previews. */
export type FestiveThemeMode = "auto" | "off" | "diwali" | NewYearPhase;

const FORCED_MODES: readonly string[] = ["off", "diwali", "yearend", "newyear"];

// Diwali follows the lunar calendar, so each year is listed explicitly, in date order.
// Each window starts on Dhanteras (two days before Lakshmi Puja) and ends four days
// after Lakshmi Puja, covering Bhai Dooj. Lakshmi Puja dates were checked against
// Drik Panchang, Dekho Panchang and AstroSage. Add the next year before this list runs out.
export const DIWALI_SEASONS: readonly FestiveSeason[] = [
  { id: "diwali-2026", name: "Diwali", startsOn: "2026-11-06", endsOn: "2026-11-12", theme: DIWALI_THEME }, // Lakshmi Puja 8 Nov
  { id: "diwali-2027", name: "Diwali", startsOn: "2027-10-27", endsOn: "2027-11-02", theme: DIWALI_THEME }, // Lakshmi Puja 29 Oct
  { id: "diwali-2028", name: "Diwali", startsOn: "2028-10-15", endsOn: "2028-10-21", theme: DIWALI_THEME }, // Lakshmi Puja 17 Oct
  { id: "diwali-2029", name: "Diwali", startsOn: "2029-11-03", endsOn: "2029-11-09", theme: DIWALI_THEME }, // Lakshmi Puja 5 Nov
  { id: "diwali-2030", name: "Diwali", startsOn: "2030-10-24", endsOn: "2030-10-30", theme: DIWALI_THEME }, // Lakshmi Puja 26 Oct
  { id: "diwali-2031", name: "Diwali", startsOn: "2031-11-12", endsOn: "2031-11-18", theme: DIWALI_THEME }, // Lakshmi Puja 14 Nov
];

/** One id for both phases, so a user's choice on 31 December still holds on 1 January. */
export const NEW_YEAR_SEASON_ID = "new-year-2027";
export const OLD_YEAR = "2026";
export const NEW_YEAR = "2027";

/** A season as the app uses it, without its calendar window. */
export type ActiveSeason = Omit<FestiveSeason, "startsOn" | "endsOn">;

// New Year timings, written in IST (+05:30) so every time zone changes over together.
/** The "Goodbye, 2026" design is shown from here. */
export const YEAR_END_STARTS_AT = Date.parse("2026-12-30T00:00:00+05:30");
/**
 * The "Happy New Year 2027" design replaces it from here, and the countdown ends here.
 * TO TEST THE CHANGEOVER: set this to a few minutes from now, then put it back.
 */
export const NEW_YEAR_STARTS_AT = Date.parse("2027-01-01T00:00:00+05:30");
/** The theme is switched off from here: 1 January, 11:59 PM is the last minute. */
export const NEW_YEAR_ENDS_AT = Date.parse("2027-01-02T00:00:00+05:30");

export const NEW_YEAR_SEASONS: Readonly<Record<NewYearPhase, ActiveSeason>> = {
  yearend: { id: NEW_YEAR_SEASON_ID, name: "Year End", theme: NEW_YEAR_THEME, phase: "yearend" },
  newyear: { id: NEW_YEAR_SEASON_ID, name: "New Year", theme: NEW_YEAR_THEME, phase: "newyear" },
};

// Returns the New Year phase running at the given moment, if any.
function findNewYearSeason(now: Date): ActiveSeason | null {
  const time = now.getTime();
  if (time < YEAR_END_STARTS_AT || time >= NEW_YEAR_ENDS_AT) return null;
  return NEW_YEAR_SEASONS[time < NEW_YEAR_STARTS_AT ? "yearend" : "newyear"];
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
  return normalised && FORCED_MODES.includes(normalised)
    ? (normalised as FestiveThemeMode)
    : "auto";
}

// Returns the festive season active on the given date, honouring the env override.
export function getActiveFestiveSeason(
  now: Date,
  mode: FestiveThemeMode,
): ActiveSeason | null {
  if (mode === "off") return null;
  if (mode === "yearend" || mode === "newyear") return NEW_YEAR_SEASONS[mode];

  const today = toLocalDateKey(now);
  const current =
    DIWALI_SEASONS.find((season) => today >= season.startsOn && today <= season.endsOn) ??
    findNewYearSeason(now);
  if (current) return current;

  return mode === "diwali" ? (DIWALI_SEASONS.at(-1) ?? null) : null;
}
