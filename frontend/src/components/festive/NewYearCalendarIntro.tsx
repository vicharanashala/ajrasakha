import { useCallback, useEffect, useRef, useState } from "react";
import { getNewYearStage, toLocalDateKey } from "@/config/festive-season";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import {
  CALENDAR_GREETING_AT_SECONDS,
  CALENDAR_SHOW_SECONDS,
  createCalendarShow,
} from "./newYearCalendar";
import { prefersReducedMotion } from "./motion";

const FADE_MS = 500;
/** Without motion the finished page is only shown briefly. */
const STILL_SHOW_MS = 2500;

// Typing should never be interrupted by the show at midnight.
function isUserTyping(): boolean {
  const element = document.activeElement;
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName))
  );
}

function msUntilMidnight(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

interface CalendarShowProps {
  oldYear: number;
  newYear: number;
  onFinished: () => void;
}

// The full-screen show itself. It can be skipped with the button or the Escape key.
function CalendarShow({ oldYear, newYear, onFinished }: CalendarShowProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const [hasNewYearStarted] = useState(() => getNewYearStage(new Date()) === "newyear");
  const [isStill] = useState(prefersReducedMotion);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const show = createCalendarShow(canvas, { oldYear, newYear, still: isStill });
    const duration = isStill ? STILL_SHOW_MS : CALENDAR_SHOW_SECONDS * 1000 - FADE_MS;
    const timer = window.setTimeout(() => setIsLeaving(true), show ? duration : 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsLeaving(true);
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", handleKeyDown);
      show?.destroy();
    };
  }, [oldYear, newYear, isStill]);

  useEffect(() => {
    if (!isLeaving) return;
    const timer = window.setTimeout(onFinished, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [isLeaving, onFinished]);

  return (
    <div
      className="newyear-intro fixed inset-0 z-[90] transition-opacity"
      style={{ opacity: isLeaving ? 0 : 1, transitionDuration: `${FADE_MS}ms` }}
    >
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      <p
        className="newyear-intro-greeting"
        style={{ animationDelay: isStill ? "0s" : `${CALENDAR_GREETING_AT_SECONDS}s` }}
      >
        {hasNewYearStarted ? `Happy New Year ${newYear}` : `${newYear} is almost here`}
      </p>
      <button
        type="button"
        onClick={() => setIsLeaving(true)}
        className="absolute right-4 top-4 min-h-11 cursor-pointer rounded-lg bg-black/50 px-5 text-sm font-semibold text-white hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        Skip
      </button>
    </div>
  );
}

// Opens the New Year theme: once a day on the first load, whenever the theme is
// switched on, and live at midnight on 31 December.
export function NewYearCalendarIntro({ newYear }: { newYear: number }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const lastShowOn = useFestiveThemeStore((state) => state.lastFireworksOn);
  // Stable so re-renders never restart a show that is already playing.
  const endShow = useCallback(() => setIsPlaying(false), []);

  useEffect(() => {
    const today = toLocalDateKey(new Date());
    if (lastShowOn === today) return;
    useFestiveThemeStore.getState().setLastFireworksOn(today);
    setIsPlaying(true);
  }, [lastShowOn]);

  useEffect(() => {
    const now = new Date();
    if (getNewYearStage(now) !== "eve") return;
    const timer = window.setTimeout(() => {
      if (isUserTyping()) return;
      useFestiveThemeStore.getState().setLastFireworksOn(toLocalDateKey(new Date()));
      setIsPlaying(true);
    }, msUntilMidnight(now));
    return () => window.clearTimeout(timer);
  }, []);

  if (!isPlaying) return null;
  return <CalendarShow oldYear={newYear - 1} newYear={newYear} onFinished={endShow} />;
}
