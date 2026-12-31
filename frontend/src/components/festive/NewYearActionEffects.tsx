import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { onFestiveAction, type FestiveAction } from "./festiveActions";
import { prefersReducedMotion } from "./motion";

const SPARK_COUNT = 10;
const EDGE_MARGIN_PX = 60;

const redBauble = (
  <>
    <path d="M32 2v9" stroke="#ffe2a0" strokeWidth="2.5" />
    <path d="M26 9h12v8H26z" fill="#ffe2a0" />
    <circle cx="32" cy="38" r="23" fill="#d92f43" />
    <path d="M9.5 34a23 23 0 0 0 45 0c-13 7-32 7-45 0z" fill="#a51c2f" />
    <path d="M10 33c13 7 31 7 44 0M11 43c12 7 30 7 42 0" stroke="#ffe2a0" strokeWidth="2.5" fill="none" />
    <ellipse cx="23" cy="27" rx="6" ry="4" fill="#ffb9bf" transform="rotate(-35 23 27)" />
  </>
);

const goldBauble = (
  <>
    <path d="M32 2v9" stroke="#d92f43" strokeWidth="2.5" />
    <path d="M26 9h12v8H26z" fill="#fff" />
    <circle cx="32" cy="38" r="23" fill="#ffd27a" />
    <path d="M9.5 34a23 23 0 0 0 45 0c-13 7-32 7-45 0z" fill="#e6a93e" />
    <path d="m32 24 4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z" fill="#fff" />
  </>
);

const star = (
  <>
    <path d="m32 3 8.5 19 20.5 2-15.5 14L50 59 32 48 14 59l4.5-21L3 24l20.5-2z" fill="#ffe2a0" />
    <path d="M32 3v45L14 59l4.5-21L3 24l20.5-2z" fill="#ffc95c" />
  </>
);

const brokenBauble = (
  <>
    <path d="M26 9h12v8H26z" fill="#ffe2a0" />
    <path d="M9 38a23 23 0 0 1 46 0l-9-6-6 8-8-7-7 8-7-6z" fill="#d92f43" />
    <path d="m14 50 8-5 4 9zm20-1 8 2-3 9-7-2zm13-5 6 3-6 6z" fill="#a51c2f" />
    <ellipse cx="22" cy="26" rx="6" ry="4" fill="#ffb9bf" transform="rotate(-35 22 26)" />
  </>
);

const gift = (
  <>
    <path d="M8 28h48v32H8z" fill="#d92f43" />
    <path d="M8 28h16v32H8z" fill="#a51c2f" />
    <path d="M4 18h56v12H4z" fill="#ef5264" />
    <path d="M27 18h10v42H27z" fill="#ffe2a0" />
    <path d="M32 18C24 2 8 6 14 14c4 5 12 5 18 4 8-16 24-12 18-4-4 5-12 5-18 4z" fill="#ffe2a0" />
  </>
);

/** What appears for each action. "fall" is used where something is turned down or removed. */
const EFFECTS: Record<FestiveAction, { art: ReactNode; motion: "pop" | "fall"; spark: string }> = {
  submit: { art: redBauble, motion: "pop", spark: "#ffe2a0" },
  accept: { art: star, motion: "pop", spark: "#ffc95c" },
  modify: { art: goldBauble, motion: "pop", spark: "#ffffff" },
  add: { art: gift, motion: "pop", spark: "#4fae74" },
  reject: { art: brokenBauble, motion: "fall", spark: "#d92f43" },
  remove: { art: brokenBauble, motion: "fall", spark: "#d92f43" },
};

interface PlayingEffect {
  id: number;
  action: FestiveAction;
  x: number;
  y: number;
}

type SparkStyle = CSSProperties & { "--spark-angle": string; "--spark-colour": string };

// One short ornament at the spot the user last clicked when an action succeeds.
// It lasts about a second and never blocks the page.
export function NewYearActionEffects() {
  const [effects, setEffects] = useState<PlayingEffect[]>([]);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    const lastPress = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    let nextId = 0;

    const rememberPress = (event: PointerEvent) => {
      lastPress.x = event.clientX;
      lastPress.y = event.clientY;
    };
    // Captured on the window, because menus and dialogs stop the event further down.
    window.addEventListener("pointerdown", rememberPress, { capture: true, passive: true });

    const stopListening = onFestiveAction((action) => {
      const keepInside = (value: number, limit: number) =>
        Math.min(limit - EDGE_MARGIN_PX, Math.max(EDGE_MARGIN_PX, value));
      setEffects((current) => [
        ...current,
        {
          id: nextId++,
          action,
          x: keepInside(lastPress.x, window.innerWidth),
          y: keepInside(lastPress.y, window.innerHeight),
        },
      ]);
    });

    return () => {
      window.removeEventListener("pointerdown", rememberPress, { capture: true });
      stopListening();
    };
  }, []);

  return effects.map(({ id, action, x, y }) => {
    const { art, motion, spark } = EFFECTS[action];
    return (
      <span
        key={id}
        aria-hidden="true"
        className="newyear-effect"
        data-motion={motion}
        style={{ left: x, top: y }}
        onAnimationEnd={(event) => {
          // Sparks end too, and their events bubble up here.
          if (event.target === event.currentTarget) {
            setEffects((current) => current.filter((effect) => effect.id !== id));
          }
        }}
      >
        <svg viewBox="0 0 64 64" className="h-full w-full overflow-visible">
          {art}
        </svg>
        {Array.from({ length: SPARK_COUNT }, (_, index) => {
          const style: SparkStyle = {
            "--spark-angle": `${(index / SPARK_COUNT) * 360}deg`,
            "--spark-colour": spark,
          };
          return <span key={index} className="newyear-spark" style={style} />;
        })}
      </span>
    );
  });
}
