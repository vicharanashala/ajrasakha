import { useEffect, useRef } from "react";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { SNOW_GLOBE_ID } from "./NewYearSnowGlobe";
import { createSnowfall } from "./snowfall";
import { prefersReducedMotion } from "./motion";

const GLOBE_CATCH_MARGIN_PX = 14;

// Hands a carried snowball to the globe when the two touch.
function dropOnGlobe({ x, y, radius }: { x: number; y: number; radius: number }): boolean {
  const globe = document.getElementById(SNOW_GLOBE_ID);
  if (!globe) return false;
  const rect = globe.getBoundingClientRect();
  const reach = radius + GLOBE_CATCH_MARGIN_PX;
  const isTouching =
    x > rect.left - reach && x < rect.right + reach && y > rect.top - reach && y < rect.bottom + reach;
  if (isTouching) globe.dispatchEvent(new Event("snowball"));
  return isTouching;
}

// Falling snow behind the page and settled snow on its cards. Both canvases ignore the
// pointer, so buttons and rows underneath work exactly as before.
export function NewYearSnow() {
  const backRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!frontRef.current || !backRef.current) return;
    const snowfall = createSnowfall(frontRef.current, backRef.current, {
      still: prefersReducedMotion(),
      canPlay: () => useFestiveThemeStore.getState().snowPlayEnabled,
      onCarry: dropOnGlobe,
    });
    return () => snowfall?.destroy();
  }, []);

  return (
    <>
      <canvas ref={backRef} aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
      <canvas ref={frontRef} aria-hidden="true" className="pointer-events-none fixed inset-0 z-30 h-full w-full" />
    </>
  );
}
