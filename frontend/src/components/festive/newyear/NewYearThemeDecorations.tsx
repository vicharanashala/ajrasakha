import { useEffect, useRef } from "react";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { prefersReducedMotion } from "../motion";
import { SantaFigure } from "./SantaFigure";
import { createSnowEngine } from "./snowEngine";

// Gentle snowfall down the sides of the screen. A mask keeps the middle clear, so it
// never crosses the text people are reading.
function SideSnow() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvasRef.current || prefersReducedMotion()) return;
    const snow = createSnowEngine(canvasRef.current, {
      colour: "#8fb9b3",
      areaPerFlake: 9000,
      maxRadius: 2.6,
    });
    return () => snow?.destroy();
  }, []);

  return <canvas ref={canvasRef} className="ny-side-snow" />;
}

// Page decoration for the New Year theme: side snowfall, a low snowdrift and a small
// Santa who strolls past now and then. Everything ignores pointer input.
export function NewYearThemeDecorations() {
  const { season, decorationsEnabled } = useFestiveSeason();
  const { isNewYearTheme } = useFestiveTheme();

  if (!season?.phase || !isNewYearTheme || !decorationsEnabled) return null;

  return (
    <div aria-hidden="true">
      <SideSnow />
      <div className="ny-ground">
        <SantaFigure className="ny-stroll" showsNextYear={season.phase === "yearend"} />
        <svg viewBox="0 0 1200 20" preserveAspectRatio="none">
          <path d="M0 10C150 2 300 15 470 9 640 3 760 14 900 8 1030 4 1120 12 1200 7V20H0Z" />
        </svg>
      </div>
    </div>
  );
}
