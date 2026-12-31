// Shared drawing helpers and colours for the Christmas and New Year theme.

export const NEW_YEAR_COLOURS = {
  nightGreen: "#0a3024",
  green: "#0e3a2c",
  cardGreen: "#174b39",
  berry: "#d92f43",
  darkBerry: "#a51c2f",
  gold: "#ffe2a0",
  deepGold: "#ffc95c",
  snow: "#ffffff",
  snowShade: "#a9cfbb",
} as const;

export const TAU = Math.PI * 2;

export type Point = readonly [number, number];

export function clamp(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

export function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// Picks a random item from a non-empty list.
export function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

// Repeatable random numbers, so a landscape looks the same after every resize.
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

export function fillPolygon(context: CanvasRenderingContext2D, points: readonly Point[], colour: string) {
  context.beginPath();
  points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
  context.closePath();
  context.fillStyle = colour;
  context.fill();
}

export function fillCircle(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  colour: string | CanvasGradient,
) {
  context.beginPath();
  context.arc(x, y, Math.max(0, radius), 0, TAU);
  context.fillStyle = colour;
  context.fill();
}

export function fillRoundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  colour: string,
) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fillStyle = colour;
  context.fill();
}

// Gently rolling snow from the left edge to the right edge, filled down to `bottom`.
export function drawSnowBank(
  context: CanvasRenderingContext2D,
  width: number,
  bottom: number,
  y: number,
  height: number,
  length: number,
  seed: number,
  colour: string,
) {
  context.beginPath();
  context.moveTo(0, bottom);
  for (let x = 0; x <= width + 12; x += 12) {
    const wave = Math.sin(x / length + seed) + Math.sin(x / (length * 0.43) + seed * 2.7) * 0.4;
    context.lineTo(x, y + wave * height);
  }
  context.lineTo(width + 12, bottom);
  context.closePath();
  context.fillStyle = colour;
  context.fill();
}

export interface PineColours {
  dark: string;
  light: string;
  snow?: string;
}

// A three-tier pine tree standing on (x, y), with optional snow on each tier.
export function drawPine(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  { dark, light, snow }: PineColours,
) {
  context.fillStyle = "#4a3024";
  context.fillRect(x - height * 0.035, y - height * 0.12, height * 0.07, height * 0.14);

  for (let tier = 0; tier < 3; tier++) {
    const halfWidth = height * (0.31 - tier * 0.075);
    const base = y - height * (0.1 + tier * 0.25);
    const top = base - height * 0.4;
    fillPolygon(context, [[x, top], [x + halfWidth, base], [x - halfWidth, base]], dark);
    fillPolygon(context, [[x, top], [x - halfWidth, base], [x - halfWidth * 0.15, base]], light);
    if (!snow) continue;
    fillPolygon(
      context,
      [
        [x, top],
        [x + halfWidth * 0.42, top + height * 0.17],
        [x + halfWidth * 0.12, top + height * 0.13],
        [x - halfWidth * 0.12, top + height * 0.18],
        [x - halfWidth * 0.42, top + height * 0.15],
      ],
      snow,
    );
  }
}

// Rows of pines from far to near, standing on `y`. `height` is the size of the nearest row.
export function drawPineForest(
  context: CanvasRenderingContext2D,
  width: number,
  y: number,
  height: number,
) {
  const random = seededRandom(12);
  const rows: Array<PineColours & { rise: number; scale: number; gap: number }> = [
    { dark: "#1d6048", light: "#24705a", rise: 0.16, scale: 0.8, gap: 0.62 },
    { dark: "#13503a", light: "#1b6249", rise: 0.08, scale: 0.9, gap: 0.8 },
    { dark: "#0b4430", light: "#175f45", rise: 0, scale: 1, gap: 1.35, snow: "#f1f8f3" },
  ];
  rows.forEach(({ rise, scale, gap, ...colours }) => {
    for (let x = -height * 0.4; x < width + height; x += height * gap * (0.75 + random() * 0.6)) {
      drawPine(context, x, y - height * rise, height * scale * (0.68 + random() * 0.36), colours);
    }
  });
}

const MAX_PIXEL_RATIO = 1.75;

// Sizes a canvas to its CSS box and returns that size in CSS pixels.
export function fitCanvas(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) {
  const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { width, height, ratio };
}

// Paints once onto an off-screen canvas, for scenery that never changes between frames.
export function paintLayer(
  width: number,
  height: number,
  ratio: number,
  paint: (context: CanvasRenderingContext2D) => void,
): HTMLCanvasElement {
  const layer = document.createElement("canvas");
  layer.width = Math.max(1, Math.round(width * ratio));
  layer.height = Math.max(1, Math.round(height * ratio));
  const context = layer.getContext("2d");
  if (context) {
    context.scale(ratio, ratio);
    paint(context);
  }
  return layer;
}

// Centres text by its drawn shape, because display fonts sit at very different heights.
export function fillCentredText(context: CanvasRenderingContext2D, text: string, x: number, y: number) {
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  const box = context.measureText(text);
  context.fillText(
    text,
    x + (box.actualBoundingBoxLeft - box.actualBoundingBoxRight) / 2,
    y + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2,
  );
}
