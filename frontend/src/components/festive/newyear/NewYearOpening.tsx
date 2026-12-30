import { useCallback, useEffect, useRef, useState } from "react";
import { NEW_YEAR, NEW_YEAR_STARTS_AT, OLD_YEAR, type NewYearPhase } from "@/config/festive-season";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { useFestiveTheme } from "@/hooks/ui/useFestiveTheme";
import { useAuthStore } from "@/stores/auth-store";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { NEW_YEAR_COPY } from "@/utils/festiveGreeting";
import { cn } from "@/lib/utils";
import { createFireworksEngine } from "../fireworks";
import { prefersReducedMotion } from "../motion";
import { OpeningBackdrop } from "./OpeningBackdrop";
import { SantaFigure } from "./SantaFigure";
import { playOpening } from "./openingTimeline";
import { createSnowEngine } from "./snowEngine";

const FADE_MS = 900;
const STILL_DURATION_MS = 5000;
/** The numerals should not hold the scene back on a slow connection. */
const FONT_WAIT_MS = 1500;
const NIGHT_SPARK_COLOURS = ["#FFD97A", "#FF6B78", "#7FE0BD", "#FFFFFF", "#FF9E5E", "#9AD8FF"];

// Waits briefly for the display font so the digits are measured at their real size.
async function loadNumeralFont() {
  const timeout = new Promise((resolve) => window.setTimeout(resolve, FONT_WAIT_MS));
  await Promise.race([document.fonts?.load("80px Modak"), timeout]).catch(() => undefined);
}

// The full-screen scene itself. Any click or key press closes it.
function OpeningShow({ phase, onClosed }: { phase: NewYearPhase; onClosed: () => void }) {
  const snowRef = useRef<HTMLCanvasElement>(null);
  const fireworksRef = useRef<HTMLCanvasElement>(null);
  const santaRef = useRef<HTMLDivElement>(null);
  const digitsRef = useRef<HTMLDivElement>(null);
  const footprintsRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [isStill] = useState(prefersReducedMotion);

  const isGoodbye = phase === "yearend";
  const copy = NEW_YEAR_COPY[phase];
  const close = useCallback(() => setIsClosing(true), []);

  useEffect(() => {
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [close]);

  useEffect(() => {
    if (!isClosing) return;
    const timer = window.setTimeout(onClosed, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [isClosing, onClosed]);

  useEffect(() => {
    let isCancelled = false;
    let cleanUp = () => {};

    const start = async () => {
      await loadNumeralFont();
      if (isCancelled) return;
      setIsReady(true);

      if (isStill) {
        const timer = window.setTimeout(close, STILL_DURATION_MS);
        cleanUp = () => window.clearTimeout(timer);
        return;
      }

      const snow =
        snowRef.current &&
        createSnowEngine(snowRef.current, { colour: "#fff", areaPerFlake: 9000, maxRadius: 4 });
      const fireworks =
        fireworksRef.current && createFireworksEngine(fireworksRef.current, NIGHT_SPARK_COLOURS);
      const stage = {
        santa: santaRef.current,
        digits: digitsRef.current,
        footprints: footprintsRef.current,
        message: messageRef.current,
        glow: glowRef.current,
      };
      if (!stage.santa || !stage.digits || !stage.footprints || !stage.message || !stage.glow) return;

      const stop = playOpening(
        phase,
        {
          santa: stage.santa,
          digits: Array.from(stage.digits.children) as HTMLElement[],
          footprints: stage.footprints,
          message: stage.message,
          glow: stage.glow,
        },
        {
          onLand: (x, y) => snow?.puff(x, y),
          onFirework: (x, y, isFinale) =>
            isFinale ? fireworks?.launchFinale(x, y) : fireworks?.launch(x, y),
          onPause: setIsPaused,
          onFinished: close,
        },
      );
      cleanUp = () => {
        stop();
        snow?.destroy();
        fireworks?.destroy();
      };
    };

    void start();
    return () => {
      isCancelled = true;
      cleanUp();
    };
  }, [phase, isStill, close]);

  return (
    <div
      role="dialog"
      aria-label={copy.title}
      onClick={close}
      className={cn("ny-opening", isClosing && "ny-opening-closing")}
    >
      <OpeningBackdrop />
      <canvas ref={fireworksRef} aria-hidden="true" className="ny-canvas" />
      <div ref={glowRef} aria-hidden="true" className={cn("ny-stage-glow", isGoodbye && "ny-stage-glow-cool")} />

      <div className={cn("ny-stage", !isReady && "invisible")} aria-hidden="true">
        <div ref={footprintsRef} className={cn("ny-footprints", isStill && "hidden")} />
        <div ref={digitsRef} className={cn("ny-digits", isStill && isGoodbye && "hidden")}>
          {Array.from(isGoodbye ? OLD_YEAR : NEW_YEAR, (digit, index) => (
            <span key={index} className={cn("ny-numeral", isGoodbye && "ny-numeral-old")}>
              {digit}
            </span>
          ))}
        </div>
        <div
          ref={santaRef}
          className={cn("ny-santa", isStill && (isGoodbye ? "ny-santa-centred" : "hidden"))}
        >
          <SantaFigure animated={!isPaused} showsNextYear={isGoodbye} />
        </div>
      </div>

      <div ref={messageRef} className="ny-message">
        <h2 data-reveal>{copy.title}</h2>
        <p data-reveal>{copy.opening}</p>
      </div>
      <canvas ref={snowRef} aria-hidden="true" className="ny-canvas" />
      <button type="button" className="ny-skip" onClick={close}>
        Skip
      </button>
    </div>
  );
}

// Plays the opening once for each New Year phase, and again whenever the user switches
// the theme back on. It waits for sign-in so nobody misses it on the login page.
export function NewYearOpening() {
  const { season, decorationsEnabled } = useFestiveSeason();
  const { isNewYearTheme } = useFestiveTheme();
  const isSignedIn = useAuthStore((state) => state.user !== null);
  const openingSeenKey = useFestiveThemeStore((state) => state.openingSeenKey);
  const [show, setShow] = useState<{ phase: NewYearPhase; key: string } | null>(null);

  const phase = season?.phase;
  const isAllowed = isNewYearTheme && decorationsEnabled && isSignedIn;
  // Includes the changeover time, so moving it for a test plays the openings again.
  const seenKey = season && phase ? `${season.id}:${phase}:${NEW_YEAR_STARTS_AT}` : null;

  useEffect(() => {
    if (!isAllowed || !phase || !seenKey || openingSeenKey === seenKey) return;
    useFestiveThemeStore.getState().setOpeningSeenKey(seenKey);
    setShow({ phase, key: `${seenKey}:${Date.now()}` });
  }, [isAllowed, phase, seenKey, openingSeenKey]);

  const handleClosed = useCallback(() => setShow(null), []);

  if (!show || !isAllowed) return null;
  return <OpeningShow key={show.key} phase={show.phase} onClosed={handleClosed} />;
}
