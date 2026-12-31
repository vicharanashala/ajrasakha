import { useEffect, useRef } from "react";
import { createSantaScene } from "./santaScene";
import { prefersReducedMotion } from "./motion";

// Low trees and snow along the foot of the page, where Santa gathers the old year into
// his sack and the new year pops out. The page gets matching space below its content.
export function NewYearSantaStrip({ newYear }: { newYear: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    const scene = createSantaScene(canvasRef.current, {
      oldYear: newYear - 1,
      newYear,
      still: prefersReducedMotion(),
    });
    return () => scene?.destroy();
  }, [newYear]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="newyear-santa-strip pointer-events-none fixed inset-x-0 bottom-0 z-[35] h-40 w-full"
    />
  );
}
