// Agriculture-themed Diwali wishes. One is picked per user per day.
export const DIWALI_WISHES: readonly string[] = [
  "May this Diwali light up every field you help nurture, and may the harvest of your hard work be as abundant as the lamps that glow tonight.",
  "Just as a single diya chases away the dark, every answer you give lights the way for a farmer. Wishing you a joyous and prosperous Diwali.",
  "May your home be filled with the warmth of lamps and the richness of a golden harvest. Thank you for standing beside India's farmers.",
  "Like seeds sown with care, your guidance grows into healthier crops and brighter livelihoods. May this festival return that joy to you many times over.",
  "As rabi sowing begins under the festive lights, we are grateful for the knowledge you share with every farming family. Happy Diwali.",
  "May the light of Diwali bring good rains, rich soil and bountiful harvests to every farmer, and lasting happiness to you and your family.",
  "Every query you resolve is a lamp lit in a farmer's home. Thank you for spreading light all year round. Wishing you a bright Diwali.",
  "May Goddess Lakshmi bless you with good health, fields full of opportunity and a season of plenty. Happy Diwali from all of us at the Review System Team.",
];

// Farming wishes for Christmas and the New Year. One is picked per user per day.
export const NEW_YEAR_WISHES: readonly string[] = [
  "Wheat is growing quietly under the winter sun. May the new year bring you the same steady growth, and a full harvest at the end of it.",
  "May your home be warm, your fields green, and may every kindness you gave farmers this year come back to you in the next.",
  "Every answer you wrote this year helped someone's crop. Thank you, and may the new year be generous to you and your family.",
  "As the rabi crop settles in and the year turns, may your days ahead be bright, healthy and full of good news from the fields.",
  "A new year is a fresh field. May you sow good things in it, and may good rain find them in time.",
  "Thank you for standing beside India's farmers all year. Wishing you a joyful Christmas and a peaceful, prosperous new year.",
];

// Hours and minutes left in the year, such as "3h 05m".
export function getTimeUntilNewYear(now: Date): string {
  const newYear = new Date(now.getFullYear() + 1, 0, 1);
  const minutesLeft = Math.max(0, Math.ceil((newYear.getTime() - now.getTime()) / 60_000));
  return `${Math.floor(minutesLeft / 60)}h ${String(minutesLeft % 60).padStart(2, "0")}m`;
}

// Returns a greeting that matches the user's local time of day.
export function getTimeOfDayGreeting(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

// Picks a stable index from a seed so each user sees one wish per day.
export function pickWishIndex(seed: string, count: number): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return count > 0 ? hash % count : 0;
}
