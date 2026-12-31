import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { cn } from "@/lib/utils";
import { fillCircle, fitCanvas, NEW_YEAR_COLOURS } from "./newYearArt";
import {
  SCULPTURE_HEIGHT,
  SCULPTURE_WIDTH,
  SNOW_SCULPTURES,
  paintSculpture,
  paintYard,
  type SnowSculpture,
} from "./snowSculptures";

export const SNOW_GLOBE_ID = "newyear-snow-globe";
/** How much of a sculpture one snowball fills. */
export const PROGRESS_PER_BALL = 0.125;
const HELD_BALL_RADIUS = 20;

interface Position {
  x: number;
  y: number;
}

interface YardProps {
  sculpture: SnowSculpture;
  progress: number;
  onAddSnow: () => void;
}

// The building area. Pick up snow from the ground and drop it on the outline.
function Yard({ sculpture, progress, onAddSnow }: YardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [heldBall, setHeldBall] = useState<Position | null>(null);

  const layout = useCallback((width: number, height: number) => {
    const scale = (height * 0.86) / SCULPTURE_HEIGHT;
    const groundY = height * 0.82;
    return { scale, groundY, left: (width - SCULPTURE_WIDTH * scale) / 2, top: height * 0.03 };
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const { width, height } = fitCanvas(canvas, context);
    const { scale, groundY, left, top } = layout(width, height);
    paintYard(context, width, height, groundY);
    paintSculpture(context, sculpture, progress, left, top, scale);
    if (heldBall) {
      fillCircle(context, heldBall.x, heldBall.y + 2, HELD_BALL_RADIUS + 1, NEW_YEAR_COLOURS.snowShade);
      fillCircle(context, heldBall.x, heldBall.y, HELD_BALL_RADIUS, NEW_YEAR_COLOURS.snow);
    }
  }, [sculpture, progress, heldBall, layout]);

  useEffect(() => {
    draw();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw]);

  const positionOf = (event: PointerEvent<HTMLCanvasElement>): Position => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    const position = positionOf(event);
    const { clientWidth, clientHeight } = event.currentTarget;
    if (progress >= 1 || position.y < layout(clientWidth, clientHeight).groundY - 14) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setHeldBall(position);
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (heldBall) setHeldBall(positionOf(event));
  };

  const handlePointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!heldBall) return;
    const { x, y } = positionOf(event);
    const { clientWidth, clientHeight } = event.currentTarget;
    const { left, scale, groundY } = layout(clientWidth, clientHeight);
    const isOverSculpture = x > left && x < left + SCULPTURE_WIDTH * scale && y < groundY;
    setHeldBall(null);
    if (isOverSculpture) onAddSnow();
  };

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`${sculpture.name}, ${Math.round(progress * 100)}% built`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setHeldBall(null)}
      className={cn(
        "h-[min(56vh,460px)] w-full touch-none rounded-lg",
        heldBall ? "cursor-grabbing" : "cursor-grab",
      )}
    />
  );
}

// Tiny snow globe in the bottom left corner. It opens a large box for building snow
// sculptures, and a snowball rolled on the page can be dropped straight onto it.
export function NewYearSnowGlobe() {
  const [isOpen, setIsOpen] = useState(false);
  const [sculptureId, setSculptureId] = useState(SNOW_SCULPTURES[0].id);
  const progressById = useFestiveThemeStore((state) => state.sculptureProgress);
  const setSculptureProgress = useFestiveThemeStore((state) => state.setSculptureProgress);
  const iconRef = useRef<HTMLCanvasElement>(null);

  const sculpture = SNOW_SCULPTURES.find(({ id }) => id === sculptureId) ?? SNOW_SCULPTURES[0];
  const progress = progressById[sculpture.id] ?? 0;

  const addSnow = useCallback(() => {
    // Read the latest value so two quick drops both count.
    const current = useFestiveThemeStore.getState().sculptureProgress[sculpture.id] ?? 0;
    setSculptureProgress(sculpture.id, current + PROGRESS_PER_BALL);
  }, [sculpture.id, setSculptureProgress]);

  // A ball carried in from the page arrives as an event from the snowfall.
  useEffect(() => {
    const button = document.getElementById(SNOW_GLOBE_ID);
    const handleSnowball = () => {
      addSnow();
      setIsOpen(true);
    };
    button?.addEventListener("snowball", handleSnowball);
    return () => button?.removeEventListener("snowball", handleSnowball);
  }, [addSnow]);

  useEffect(() => {
    const canvas = iconRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const { width, height } = fitCanvas(canvas, context);
    paintYard(context, width, height, height * 0.78);
    paintSculpture(context, sculpture, Math.max(progress, 0.35), width * 0.16, height * 0.1, (width * 0.68) / SCULPTURE_WIDTH);
  }, [sculpture, progress]);

  return (
    <>
      <button
        id={SNOW_GLOBE_ID}
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Open the snow sculpture box"
        title="Build a snow sculpture"
        className="fixed bottom-1 left-1 z-40 h-7 w-7 cursor-pointer overflow-hidden rounded-full border-2 border-white/90 shadow-md transition-transform hover:scale-125 focus-visible:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-festive-accent"
      >
        <canvas ref={iconRef} aria-hidden="true" className="h-full w-full" />
      </button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-xl">Snow sculptures</DialogTitle>
            <DialogDescription>
              Pick up snow from the ground and drop it on the outline. You can also brush a
              snowball off any card and drop it on the globe.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Choose a sculpture">
            {SNOW_SCULPTURES.map(({ id, name }) => (
              <Button
                key={id}
                size="sm"
                variant={id === sculpture.id ? "default" : "outline"}
                aria-pressed={id === sculpture.id}
                onClick={() => setSculptureId(id)}
              >
                {name}
              </Button>
            ))}
          </div>

          <Yard sculpture={sculpture} progress={progress} onAddSnow={addSnow} />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {progress >= 1 ? `Your ${sculpture.name.toLowerCase()} is finished!` : `${Math.round(progress * 100)}% built`}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setSculptureProgress(sculpture.id, 0)}>
                Start over
              </Button>
              <Button size="sm" onClick={addSnow} disabled={progress >= 1}>
                Add a snowball
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
