import { getNewYearStage, toLocalDateKey } from "@/config/festive-season";
import {
  NEW_YEAR_COLOURS as COLOURS,
  TAU,
  clamp,
  drawPineForest,
  drawSnowBank,
  fillCentredText,
  fillCircle,
  fillRoundRect,
  fitCanvas,
  paintLayer,
  pick,
  randomBetween,
  seededRandom,
} from "./newYearArt";

/** Whole length of the opening, including the fade back to the app. */
export const CALENDAR_SHOW_SECONDS = 10;
/** When the greeting under the calendar appears. */
export const CALENDAR_GREETING_AT_SECONDS = 6.4;

const DAYS_SHOWN = 5;
/** When each December page starts to tear, and how long it takes. The last one goes slowly. */
const TEARS = [
  { at: 0.8, takes: 0.55 },
  { at: 1.4, takes: 0.55 },
  { at: 1.9, takes: 0.5 },
  { at: 2.35, takes: 0.55 },
  { at: 3.9, takes: 1.6 },
];
const ZOOM = { from: 5, to: 6.6, amount: 0.09 };
const CONFETTI = { from: 5.4, to: 8.6 };
const CONFETTI_COLOURS = ["#ffffff", COLOURS.gold, COLOURS.berry, "#4fae74", COLOURS.deepGold];
/** Pages count as gone once they have fallen this far past the end of their tear. */
const TEAR_END = 1.25;

// The opening celebrates a year that has begun, so it waits for 1 January and then
// plays on the first load of each day until the season ends.
export function isCalendarDue(now: Date, lastShownOn: string | null): boolean {
  return getNewYearStage(now) === "newyear" && lastShownOn !== toLocalDateKey(now);
}

const displayFont = (size: number) => `400 ${Math.round(size)}px Anton, Impact, sans-serif`;

interface Scrap {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  gravity: number;
  spin: number;
  turn: number;
  size: number;
  age: number;
  life: number;
  colour: string;
}

interface CalendarPage {
  image: HTMLCanvasElement;
  at: number;
  takes: number;
  side: 1 | -1;
}

function easeInOut(amount: number): number {
  return amount < 0.5 ? 4 * amount ** 3 : 1 - (-2 * amount + 2) ** 3 / 2;
}

// Deep green striped wall with a pine garland, a small forest and snow at its foot.
function paintWall(context: CanvasRenderingContext2D, width: number, height: number) {
  const random = seededRandom(3);
  context.fillStyle = COLOURS.green;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#134534";
  for (let x = 0; x < width; x += 90) context.fillRect(x, 0, 45, height);

  const ground = height - Math.max(44, height * 0.08);
  drawPineForest(context, width, ground + 6, Math.min(130, height * 0.17));
  drawSnowBank(context, width, height, ground, 5, 170, 2, "#cfe3d7");
  drawSnowBank(context, width, height, ground + 14, 4, 230, 6, "#f7fbf8");

  // Garland across the top: needles in three greens, then berries and lights.
  const swags = Math.max(2, Math.round(width / 420));
  const swagWidth = width / swags;
  const garlandY = (x: number) => {
    const across = (x % swagWidth) / swagWidth;
    return 6 + across * (1 - across) * 4 * Math.min(58, height * 0.08);
  };
  context.lineCap = "round";
  ["#0b4a31", "#1b7a4e", "#3f9a66"].forEach((colour, layer) => {
    context.strokeStyle = colour;
    context.lineWidth = 3.2 - layer * 0.5;
    context.beginPath();
    for (let x = 0; x < width; x += 2.6) {
      const angle = random() * TAU;
      const length = 10 + random() * 16;
      const y = garlandY(x);
      context.moveTo(x, y);
      context.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
    }
    context.stroke();
  });
  for (let x = 24, index = 0; x < width; x += 46, index++) {
    const y = garlandY(x) + 8;
    if (index % 3 === 2) {
      fillCircle(context, x, y, 9, COLOURS.berry);
      fillCircle(context, x - 3, y - 3, 2.6, "#ffb9bf");
      continue;
    }
    const glow = context.createRadialGradient(x, y, 0, x, y, 20);
    glow.addColorStop(0, "#ffe2a0cc");
    glow.addColorStop(1, "#ffe2a000");
    context.fillStyle = glow;
    context.fillRect(x - 20, y - 20, 40, 40);
    fillCircle(context, x, y, 4, "#fff6d8");
  }
}

function drawSnowflake(context: CanvasRenderingContext2D, size: number) {
  context.strokeStyle = "#ffffff";
  context.lineWidth = size * 0.12;
  context.lineCap = "round";
  context.beginPath();
  for (let arm = 0; arm < 6; arm++) {
    const along = (reach: number, side: number) => {
      const angle = (arm * TAU) / 6 + side;
      return [Math.cos(angle) * reach, Math.sin(angle) * reach] as const;
    };
    context.moveTo(0, 0);
    context.lineTo(...along(size, 0));
    context.moveTo(...along(size * 0.9, 0.27));
    context.lineTo(...along(size * 0.62, 0));
    context.lineTo(...along(size * 0.9, -0.27));
  }
  context.stroke();
}

export interface CalendarShowOptions {
  oldYear: number;
  newYear: number;
  /** Shows only the finished New Year page, without motion. */
  still: boolean;
}

// Tears the last pages off the old year's calendar until the first page of the new
// year is showing. Returns null when canvas drawing is not available.
export function createCalendarShow(
  canvas: HTMLCanvasElement,
  { oldYear, newYear, still }: CalendarShowOptions,
): { destroy: () => void } | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  const { width, height, ratio } = fitCanvas(canvas, context);
  const pageWidth = Math.min(width * 0.62, height * 0.52);
  const pageHeight = pageWidth * 1.18;
  const left = (width - pageWidth) / 2;
  const top = height * 0.13;

  // Every page shares one torn edge, because they all come off the same strip.
  const tornEdge = Array.from({ length: 27 }, (_, index) => ({
    x: (index / 26) * pageWidth,
    y: pageHeight * (0.012 + Math.random() * 0.022),
  }));

  const paintPage = (date: Date) =>
    paintLayer(pageWidth, pageHeight, ratio, (page) => {
      const isNewYear = date.getFullYear() === newYear;
      const mainColour = isNewYear ? COLOURS.berry : COLOURS.green;
      page.fillStyle = "#ffffff";
      page.beginPath();
      page.moveTo(0, pageHeight);
      tornEdge.forEach(({ x, y }) => page.lineTo(x, y));
      page.lineTo(pageWidth, pageHeight);
      page.closePath();
      page.fill();

      page.fillStyle = mainColour;
      page.fillRect(0, pageHeight * 0.05, pageWidth, pageHeight * 0.3);
      page.fillStyle = "#ffffff";
      page.font = displayFont(pageHeight * 0.25);
      fillCentredText(page, String(date.getFullYear()), pageWidth / 2, pageHeight * 0.202);
      page.fillStyle = mainColour;
      page.font = displayFont(pageHeight * 0.42);
      fillCentredText(page, String(date.getDate()), pageWidth / 2, pageHeight * 0.6);
      page.fillStyle = "#16301c";
      page.font = displayFont(pageHeight * 0.07);
      const weekday = date.toLocaleDateString("en-IN", { weekday: "long" });
      const month = date.toLocaleDateString("en-IN", { month: "long" });
      fillCentredText(page, `${weekday} · ${month}`, pageWidth / 2, pageHeight * 0.905);
    });

  const wall = paintLayer(width, height, ratio, (layer) => {
    paintWall(layer, width, height);
    layer.fillStyle = "#04140d66";
    layer.fillRect(left + 12, top + 16, pageWidth, pageHeight);
    // The rest of the pad, showing as a few page edges.
    for (let sheet = 5; sheet > 0; sheet--) {
      fillRoundRect(layer, left + sheet * 1.6, top + sheet * 2.2, pageWidth, pageHeight, 2, sheet % 2 ? "#dfe7e1" : "#ffffff");
    }
  });

  let pages: CalendarPage[] = [];
  let newYearPage: HTMLCanvasElement | null = null;
  const paintPages = () => {
    pages = TEARS.map((tear, index) => ({
      ...tear,
      image: paintPage(new Date(oldYear, 11, 32 - DAYS_SHOWN + index)),
      side: index % 2 ? 1 : -1,
    }));
    newYearPage = paintPage(new Date(newYear, 0, 1));
  };

  let scraps: Scrap[] = [];
  let frameId = 0;
  let isStopped = false;

  const drawScraps = (seconds: number) => {
    scraps = scraps.filter((scrap) => {
      scrap.age += seconds;
      if (scrap.age > scrap.life) return false;
      scrap.velocityY += scrap.gravity * seconds;
      scrap.x += scrap.velocityX * seconds;
      scrap.y += scrap.velocityY * seconds;
      const angle = scrap.turn + scrap.age * scrap.spin;
      context.save();
      context.globalAlpha = Math.min(1, (1 - scrap.age / scrap.life) * 2);
      context.translate(scrap.x, scrap.y);
      context.rotate(angle);
      context.scale(1, Math.cos(angle * 1.7));
      context.fillStyle = scrap.colour;
      context.fillRect(-scrap.size, -scrap.size * 0.7, scrap.size * 2, scrap.size * 1.4);
      context.restore();
      return true;
    });
  };

  const tearBits = () => {
    scraps.push({
      x: left + Math.random() * pageWidth,
      y: top + pageHeight * 0.03,
      velocityX: randomBetween(-120, 120),
      velocityY: randomBetween(-160, -20),
      gravity: 900,
      spin: randomBetween(3, 9),
      turn: randomBetween(0, TAU),
      size: randomBetween(2, 5),
      age: 0,
      life: 0.9,
      colour: "#ffffff",
    });
  };

  const drawPage = (page: CalendarPage, time: number) => {
    const progress = (time - page.at) / page.takes;
    if (progress >= TEAR_END) return;

    context.save();
    if (progress <= 0) {
      // The very last page trembles just before it gives way.
      const isTrembling = page === pages.at(-1) && time > page.at - 1;
      context.translate(left, top);
      context.rotate(isTrembling ? Math.sin(time * 30) * 0.012 : 0);
      context.drawImage(page.image, 0, 0, pageWidth, pageHeight);
      context.restore();
      return;
    }

    const lift = clamp(progress / 0.3);
    const fall = clamp((progress - 0.22) / 0.98);
    const flip = Math.cos(fall * 5.2);
    context.globalAlpha = 0.28 * (1 - fall);
    context.fillStyle = "#04140d";
    context.fillRect(left + 20 * lift, top + 30 * lift, pageWidth, pageHeight);
    context.globalAlpha = 1;
    context.translate(
      left + pageWidth / 2 + page.side * fall * width * 0.42,
      top + pageHeight / 2 - Math.sin((lift * Math.PI) / 2) * 26 + fall * fall * height * 1.2,
    );
    context.rotate(page.side * (lift * 0.07 + fall * 1.5));
    context.transform(flip, 0, page.side * -0.14 * lift, 1, 0, 0);
    if (flip > 0) {
      context.drawImage(page.image, -pageWidth / 2, -pageHeight / 2, pageWidth, pageHeight);
    } else {
      context.fillStyle = "#e9efea";
      context.fillRect(-pageWidth / 2, -pageHeight / 2, pageWidth, pageHeight);
    }
    context.restore();
    if (progress < 0.2) [0, 1].forEach(tearBits);
  };

  const drawFrame = (time: number, seconds: number) => {
    context.clearRect(0, 0, width, height);
    context.save();
    const zoom = 1 + ZOOM.amount * easeInOut(clamp((time - ZOOM.from) / (ZOOM.to - ZOOM.from)));
    context.translate(width / 2, height * 0.45);
    context.scale(zoom, zoom);
    context.translate(-width / 2, -height * 0.45);
    context.drawImage(wall, 0, 0, width, height);

    for (let index = 0; index < 11; index++) {
      const speed = 0.03 * (1 + (index % 3));
      context.save();
      context.translate(
        ((index * 0.137 + 0.05) % 1) * width,
        ((index * 0.31 + time * speed) % 1.15) * height - 20,
      );
      context.rotate(time * 0.2 + index);
      context.globalAlpha = 0.45;
      drawSnowflake(context, 11 + (index % 4) * 6);
      context.restore();
    }

    if (newYearPage) context.drawImage(newYearPage, left, top, pageWidth, pageHeight);
    for (let index = pages.length - 1; index >= 0; index--) drawPage(pages[index], time);

    // Metal strip and nail that hold the pad.
    fillRoundRect(context, left - 8, top - 14, pageWidth + 16, pageHeight * 0.045 + 14, 4, COLOURS.nightGreen);
    fillRoundRect(context, left - 8, top - 14, pageWidth + 16, 5, 2.5, COLOURS.deepGold);
    fillCircle(context, width / 2, top - 23, 8, "#c99a3a");
    fillCircle(context, width / 2 - 2, top - 25, 3, "#fff1c9");
    context.restore();

    if (time > CONFETTI.from && time < CONFETTI.to) {
      for (let count = 0; count < 3; count++) {
        scraps.push({
          x: Math.random() * width,
          y: -14,
          velocityX: randomBetween(-40, 40),
          velocityY: randomBetween(120, 260),
          gravity: 40,
          spin: randomBetween(2, 6),
          turn: randomBetween(0, TAU),
          size: randomBetween(4, 8),
          age: 0,
          life: 4,
          colour: pick(CONFETTI_COLOURS),
        });
      }
    }
    drawScraps(seconds);
  };

  const start = () => {
    if (isStopped) return;
    paintPages();
    if (still) {
      drawFrame(CALENDAR_SHOW_SECONDS, 0);
      return;
    }
    const startedAt = performance.now();
    let lastFrameAt = startedAt;
    const tick = (now: number) => {
      const seconds = Math.min((now - lastFrameAt) / 1000, 0.05);
      lastFrameAt = now;
      drawFrame((now - startedAt) / 1000, seconds);
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
  };

  // The pages are drawn as pictures, so the font has to be ready first. A slow
  // connection must not hold up the app, so this waits a moment at most.
  context.drawImage(wall, 0, 0, width, height);
  const fontReady = document.fonts?.load(displayFont(80), String(newYear)) ?? Promise.resolve();
  const giveUp = new Promise((resolve) => window.setTimeout(resolve, 900));
  Promise.race([fontReady, giveUp]).then(start, start);

  return {
    destroy: () => {
      isStopped = true;
      cancelAnimationFrame(frameId);
    },
  };
}
