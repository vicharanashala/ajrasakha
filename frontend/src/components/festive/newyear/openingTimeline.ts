import type { NewYearPhase } from "@/config/festive-season";

export interface OpeningStage {
  santa: HTMLElement;
  digits: HTMLElement[];
  footprints: HTMLElement;
  message: HTMLElement;
  glow: HTMLElement;
}

export interface OpeningEffects {
  /** A digit touched the snow at this point. */
  onLand: (x: number, y: number) => void;
  onFirework: (x: number, y: number, isFinale: boolean) => void;
  /** Santa stopped or set off again. */
  onPause: (isPaused: boolean) => void;
  onFinished: () => void;
}

/** Santa's height as a share of the figure's width. */
const FIGURE_RATIO = 0.928;
/** Centre of the sack, measured from the figure's left edge. */
const SACK_X = 0.26;
/** Santa's front, measured the same way. */
const FRONT_X = 0.88;

const GOODBYE = { walkIn: 4800, pause: 2700, walkOut: 1900 };
const WELCOME = { walk: 6300, finale: 3700 };
const LEAP_MS = 900;
const TUMBLE_MS = 1500;

const move = (x: number) => `translateX(${x}px)`;
const centreOf = (element: HTMLElement) => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, x: rect.left + rect.width / 2, bottom: rect.bottom };
};

// Plays the opening for the given phase, about ten seconds long. Returns a function
// that cancels everything still running.
export function playOpening(phase: NewYearPhase, stage: OpeningStage, effects: OpeningEffects) {
  const animations: Animation[] = [];
  const timers: number[] = [];
  const at = (delay: number, run: () => void) => timers.push(window.setTimeout(run, delay));
  const animate = (element: Element, frames: Keyframe[], options: KeyframeAnimationOptions) =>
    animations.push(element.animate(frames, { fill: "both", ...options }));

  const screenWidth = window.innerWidth;
  const width = stage.santa.offsetWidth;
  const height = width * FIGURE_RATIO;

  // Footprints appear up to Santa's feet as he walks from one x to another.
  const walk = (from: number, to: number, duration: number, delay = 0) => {
    const feet = (x: number) =>
      `inset(0 ${Math.max(0, screenWidth - x - width * 0.6)}px 0 0)`;
    animate(stage.santa, [{ transform: move(from) }, { transform: move(to) }], {
      duration,
      delay,
      fill: delay ? "forwards" : "both",
    });
    animate(stage.footprints, [{ clipPath: feet(from) }, { clipPath: feet(to) }], {
      duration,
      delay,
      fill: delay ? "forwards" : "both",
    });
  };

  const showMessage = (delay: number) => {
    animate(stage.glow, [{ opacity: 0 }, { opacity: 1 }], { duration: 1400, delay });
    stage.message.querySelectorAll("[data-reveal]").forEach((part, index) =>
      animate(
        part,
        [
          { opacity: 0, transform: "translateY(22px)", filter: "blur(8px)" },
          { opacity: 1, transform: "none", filter: "blur(0)" },
        ],
        { duration: 900, delay: delay + index * 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      ),
    );
  };

  // 31 December: each digit of 2026 leaps over Santa into the sack, he stops for the
  // goodbye, then walks away with the year.
  const playGoodbye = () => {
    const stopX = (screenWidth - width) / 2;
    const travel = stopX + width;
    const santaAt = (time: number) => -width + Math.min(1, time / GOODBYE.walkIn) * travel;
    const sackDigits = stage.santa.querySelectorAll("[data-sack-digit]");

    walk(-width, stopX, GOODBYE.walkIn);
    stage.digits.forEach((digit, index) => {
      const { left, x } = centreOf(digit);
      const reachedAt = ((left - FRONT_X * width + width) / travel) * GOODBYE.walkIn;
      const start = Math.min(GOODBYE.walkIn - 150, Math.max(200, reachedAt));
      const sackX = santaAt(start + LEAP_MS) + (0.16 + index * 0.1) * width;
      const shift = sackX - x;

      animate(
        digit,
        [
          { transform: "none", opacity: 1, offset: 0 },
          { transform: "scale(1.1, 0.82)", offset: 0.16, easing: "ease-out" },
          { transform: `translate(${shift * 0.5}px, ${-height * 1.2}px) rotate(-70deg) scale(0.42)`, offset: 0.6, easing: "ease-in" },
          { transform: `translate(${shift}px, ${-height * 0.66}px) rotate(-20deg) scale(0.17)`, opacity: 1, offset: 0.98 },
          { transform: `translate(${shift}px, ${-height * 0.62}px) scale(0.1)`, opacity: 0, offset: 1 },
        ],
        { duration: LEAP_MS, delay: start },
      );
      if (sackDigits[index]) {
        animate(sackDigits[index], [{ opacity: 0 }, { opacity: 1 }], {
          duration: 120,
          delay: start + LEAP_MS - 90,
        });
      }
    });

    const leaveAt = GOODBYE.walkIn + GOODBYE.pause;
    showMessage(GOODBYE.walkIn - 200);
    at(GOODBYE.walkIn, () => effects.onPause(true));
    at(leaveAt, () => effects.onPause(false));
    walk(stopX, screenWidth + width * 0.2, GOODBYE.walkOut, leaveAt);
    at(leaveAt + GOODBYE.walkOut - 200, effects.onFinished);
  };

  // 1 January: 2027 tumbles out of the sack digit by digit as Santa walks off, then
  // fireworks fill the sky.
  const playWelcome = () => {
    const endX = screenWidth + width * 0.2;
    walk(-width, endX, WELCOME.walk);

    const tumble = (y: number, scale: [number, number], turn: number, offset: number, easing = "ease-in", opacity = 1) => ({
      transform: `translateY(${y}px) rotate(${turn}deg) scale(${scale[0]}, ${scale[1]})`,
      offset,
      easing,
      opacity,
    });

    stage.digits.forEach((digit, index) => {
      const { x, bottom } = centreOf(digit);
      const start = ((x - SACK_X * width + width) / (endX + width)) * WELCOME.walk;
      animate(
        digit,
        [
          tumble(-height * 0.42, [0.12, 0.12], -30, 0, "ease-out", 0),
          tumble(-height * 0.95, [0.34, 0.34], -60, 0.22),
          tumble(0, [0.78, 0.62], 8, 0.46, "ease-out"),
          tumble(-height * 0.22, [0.88, 0.94], -7, 0.62),
          tumble(0, [1.1, 0.88], 2, 0.77, "ease-out"),
          tumble(-6, [0.97, 1.04], 0, 0.89),
          tumble(0, [1, 1], 0, 1),
        ],
        { duration: TUMBLE_MS, delay: start },
      );
      at(start + TUMBLE_MS * 0.46, () => effects.onLand(x, bottom));
      at(start + TUMBLE_MS * 0.5, () =>
        effects.onFirework(x, window.innerHeight * (0.16 + (index % 2) * 0.1), false),
      );
    });

    showMessage(WELCOME.walk - 1100);
    [0.18, 0.82, 0.34, 0.66].forEach((share, index) =>
      at(WELCOME.walk - 500 + index * 380, () =>
        effects.onFirework(screenWidth * share, window.innerHeight * (0.14 + (index % 2) * 0.12), false),
      ),
    );
    at(WELCOME.walk + 900, () =>
      effects.onFirework(screenWidth / 2, window.innerHeight * 0.2, true),
    );
    at(WELCOME.walk + WELCOME.finale, effects.onFinished);
  };

  if (phase === "yearend") playGoodbye();
  else playWelcome();

  return () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    animations.forEach((animation) => animation.cancel());
  };
}
