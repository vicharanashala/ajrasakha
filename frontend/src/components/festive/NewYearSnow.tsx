import { useEffect, useRef, type RefObject } from "react";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { catchSnowball, findSnowWindow } from "./NewYearSnowGlobe";
import { createSnowfall, type Snowfall } from "./snowfall";
import { prefersReducedMotion } from "./motion";

// Falling snow behind the page and settled snow on its cards. Both canvases ignore the
// pointer, so buttons and rows underneath work exactly as before.
export function NewYearSnow({ snowfallRef }: { snowfallRef: RefObject<Snowfall | null> }) {
  const backRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!frontRef.current || !backRef.current) return;
    const snowfall = createSnowfall(frontRef.current, backRef.current, {
      still: prefersReducedMotion(),
      canPlay: () => useFestiveThemeStore.getState().snowPlayEnabled,
      onCatch: catchSnowball,
      findCover: findSnowWindow,
    });
    snowfallRef.current = snowfall;
    return () => {
      snowfallRef.current = null;
      snowfall?.destroy();
    };
  }, [snowfallRef]);

  return (
    <>
      <canvas ref={backRef} aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
      <canvas ref={frontRef} aria-hidden="true" className="pointer-events-none fixed inset-0 z-30 h-full w-full" />
    </>
  );
}
