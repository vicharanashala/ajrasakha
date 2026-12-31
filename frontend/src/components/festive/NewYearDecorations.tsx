import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { NewYearActionEffects } from "./NewYearActionEffects";
import { NewYearCalendarIntro } from "./NewYearCalendarIntro";
import { NewYearSantaStrip } from "./NewYearSantaStrip";
import { NewYearSnow } from "./NewYearSnow";
import { NewYearSnowGlobe } from "./NewYearSnowGlobe";

// Everything that moves in the New Year theme. Loaded only while the theme is showing.
export default function NewYearDecorations({ newYear }: { newYear: number }) {
  const snowPlayEnabled = useFestiveThemeStore((state) => state.snowPlayEnabled);

  return (
    <>
      <NewYearSnow />
      <NewYearSantaStrip newYear={newYear} />
      {snowPlayEnabled && <NewYearSnowGlobe />}
      <NewYearActionEffects />
      <NewYearCalendarIntro newYear={newYear} />
    </>
  );
}
