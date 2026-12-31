import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { prefersReducedMotion } from "./motion";
import { fitCanvas } from "./newYearArt";
import type { BallPosition } from "./snowfall";
import {
  SCULPTURE_HEIGHT,
  SCULPTURE_WIDTH,
  SNOW_SCULPTURES,
  paintSculpture,
  paintYard,
  type SnowSculpture,
} from "./snowSculptures";

const SNOW_GLOBE_ID = "newyear-snow-globe";
const SNOW_WINDOW_ID = "newyear-snow-window";
const SNOW_YARD_ID = "newyear-snow-yard";
const SNOWBALL_EVENT = "snowball";
/** How much of a sculpture one snowball fills. */
const PROGRESS_PER_BALL = 0.125;
const GLOBE_CATCH_MARGIN_PX = 14;

// Where the sculpture stands inside a building area of the given size.
function yardLayout(width: number, height: number) {
  const scale = (height * 0.86) / SCULPTURE_HEIGHT;
  return {
    scale,
    groundY: height * 0.82,
    left: (width - SCULPTURE_WIDTH * scale) / 2,
    top: height * 0.03,
  };
}

function isOverSculpture({ x, y }: BallPosition, yard: DOMRect): boolean {
  const { left, scale, groundY } = yardLayout(yard.width, yard.height);
  const insideX = x - yard.left;
  const insideY = y - yard.top;
  return insideX > left && insideX < left + SCULPTURE_WIDTH * scale && insideY > 0 && insideY < groundY;
}

function isTouching({ x, y, radius }: BallPosition, target: DOMRect): boolean {
  const reach = radius + GLOBE_CATCH_MARGIN_PX;
  return x > target.left - reach && x < target.right + reach && y > target.top - reach && y < target.bottom + reach;
}

/** The open sculpture window, which lies over the page and hides the snow beneath it. */
export const findSnowWindow = () => document.getElementById(SNOW_WINDOW_ID);

/** Packs a snowball onto the sculpture, or onto the globe button. Returns whether it was used. */
export function catchSnowball(ball: BallPosition): boolean {
  const globe = document.getElementById(SNOW_GLOBE_ID);
  if (!globe) return false;
  const yard = document.getElementById(SNOW_YARD_ID);
  const isCaught =
    isTouching(ball, globe.getBoundingClientRect()) ||
    (yard !== null && isOverSculpture(ball, yard.getBoundingClientRect()));
  // The globe cancels the event when it takes the snow. A finished sculpture takes no more.
  return isCaught && !globe.dispatchEvent(new Event(SNOWBALL_EVENT, { cancelable: true }));
}

interface YardProps {
  sculpture: SnowSculpture;
  progress: number;
  onPickUp: (x: number, y: number) => void;
}

// The building area. Pressing on the ground picks up a snowball, which then belongs to the
// page's snow layer, so it can be packed here or thrown anywhere on the page.
function Yard({ sculpture, progress, onPickUp }: YardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const draw = () => {
      const { width, height } = fitCanvas(canvas, context);
      const { scale, groundY, left, top } = yardLayout(width, height);
      paintYard(context, width, height, groundY);
      paintSculpture(context, sculpture, progress, left, top, scale);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [sculpture, progress]);

  const handlePointerDown = ({ currentTarget, clientX, clientY }: PointerEvent<HTMLCanvasElement>) => {
    const rect = currentTarget.getBoundingClientRect();
    const isOnGround = clientY - rect.top > yardLayout(rect.width, rect.height).groundY - 14;
    if (isOnGround) onPickUp(clientX, clientY);
  };

  return (
    <canvas
      ref={canvasRef}
      id={SNOW_YARD_ID}
      role="img"
      aria-label={`${sculpture.name}, ${Math.round(progress * 100)}% built`}
      onPointerDown={handlePointerDown}
      // Dragging a snowball across the page must not select its text.
      onMouseDown={(event) => event.preventDefault()}
      className="h-[clamp(9rem,calc(100dvh-27rem),20rem)] w-full shrink-0 cursor-grab touch-none rounded-lg active:cursor-grabbing"
    />
  );
}

// Tiny snow globe in the bottom left corner. It opens a window for building snow sculptures.
// The window lies on the page under the snow, so snow can be carried and thrown both ways.
export function NewYearSnowGlobe({ onPickUp }: Pick<YardProps, "onPickUp">) {
  const [isOpen, setIsOpen] = useState(false);
  const [sculptureId, setSculptureId] = useState(SNOW_SCULPTURES[0].id);
  const progressById = useFestiveThemeStore((state) => state.sculptureProgress);
  const setSculptureProgress = useFestiveThemeStore((state) => state.setSculptureProgress);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const iconRef = useRef<HTMLCanvasElement>(null);

  const sculpture = SNOW_SCULPTURES.find(({ id }) => id === sculptureId) ?? SNOW_SCULPTURES[0];
  const progress = progressById[sculpture.id] ?? 0;
  const isFinished = progress >= 1;

  const addSnow = useCallback((): boolean => {
    // Read the latest value so two quick drops both count.
    const current = useFestiveThemeStore.getState().sculptureProgress[sculpture.id] ?? 0;
    if (current >= 1) return false;
    setSculptureProgress(sculpture.id, current + PROGRESS_PER_BALL);
    return true;
  }, [sculpture.id, setSculptureProgress]);

  // A ball carried in from the page arrives as an event from the snowfall. The window opens
  // without taking focus, so it never interrupts someone who is typing.
  useEffect(() => {
    const button = buttonRef.current;
    const handleSnowball = (event: Event) => {
      if (addSnow()) event.preventDefault();
      setIsOpen(true);
    };
    button?.addEventListener(SNOWBALL_EVENT, handleSnowball);
    return () => button?.removeEventListener(SNOWBALL_EVENT, handleSnowball);
  }, [addSnow]);

  useEffect(() => {
    const canvas = iconRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const { width, height } = fitCanvas(canvas, context);
    paintYard(context, width, height, height * 0.78);
    paintSculpture(context, sculpture, Math.max(progress, 0.35), width * 0.16, height * 0.1, (width * 0.68) / SCULPTURE_WIDTH);
  }, [sculpture, progress]);

  const close = () => {
    setIsOpen(false);
    buttonRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
  };

  return (
    <>
      <button
        ref={buttonRef}
        id={SNOW_GLOBE_ID}
        type="button"
        onClick={() => setIsOpen((wasOpen) => !wasOpen)}
        onKeyDown={handleKeyDown}
        aria-label="Snow sculptures"
        aria-expanded={isOpen}
        aria-controls={SNOW_WINDOW_ID}
        title="Build a snow sculpture"
        className="fixed bottom-1 left-1 z-40 h-7 w-7 cursor-pointer overflow-hidden rounded-full border-2 border-white/90 shadow-md transition-transform hover:scale-125 focus-visible:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-festive-accent"
      >
        <canvas ref={iconRef} aria-hidden="true" className="h-full w-full" />
      </button>

      {isOpen && (
        <section
          id={SNOW_WINDOW_ID}
          data-snow-ledge
          aria-labelledby={`${SNOW_WINDOW_ID}-title`}
          onKeyDown={handleKeyDown}
          // One layer below the settled snow (z-30), so snowballs pass over the window. The
          // height leaves room for the garland above and Santa below.
          className="fixed bottom-28 left-2 z-[29] flex max-h-[calc(100dvh-14.5rem)] w-[min(30rem,calc(100vw-1rem))] flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id={`${SNOW_WINDOW_ID}-title`} className="text-lg font-semibold leading-tight">
                Snow sculptures
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {prefersReducedMotion()
                  ? "Add snowballs to fill the outline."
                  : "Brush snow off the page and carry it onto the outline, or pick some up from the ground here."}
              </p>
            </div>
            <Button variant="ghost" size="icon" onClick={close} aria-label="Close snow sculptures">
              <X className="h-4 w-4" />
            </Button>
          </div>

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

          <Yard sculpture={sculpture} progress={progress} onPickUp={onPickUp} />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {isFinished ? `Your ${sculpture.name.toLowerCase()} is finished!` : `${Math.round(progress * 100)}% built`}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setSculptureProgress(sculpture.id, 0)}>
                Start over
              </Button>
              <Button size="sm" onClick={addSnow} disabled={isFinished}>
                Add a snowball
              </Button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
