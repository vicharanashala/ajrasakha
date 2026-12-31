import { useCallback, useRef } from "react";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { NewYearActionEffects } from "./NewYearActionEffects";
import { NewYearCalendarIntro } from "./NewYearCalendarIntro";
import { NewYearSantaStrip } from "./NewYearSantaStrip";
import { NewYearSnow } from "./NewYearSnow";
import { NewYearSnowGlobe } from "./NewYearSnowGlobe";
import type { Snowfall } from "./snowfall";

// Everything that moves in the New Year theme. Loaded only while the theme is showing.
export default function NewYearDecorations({ newYear }: { newYear: number }) {
  const snowPlayEnabled = useFestiveThemeStore((state) => state.snowPlayEnabled);
  const snowfallRef = useRef<Snowfall | null>(null);
  const pickUpSnow = useCallback((x: number, y: number) => snowfallRef.current?.pickUp(x, y), []);

  return (
    <>
      <NewYearSnow snowfallRef={snowfallRef} />
      <NewYearSantaStrip newYear={newYear} />
      {snowPlayEnabled && <NewYearSnowGlobe onPickUp={pickUpSnow} />}
      <NewYearActionEffects />
      <NewYearCalendarIntro newYear={newYear} />
    </>
  );
}
