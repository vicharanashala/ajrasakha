import {
  NEW_YEAR_COLOURS as COLOURS,
  TAU,
  drawPineForest,
  drawSnowBank,
  fillCircle,
  fillPolygon,
  fillRoundRect,
  paintLayer,
} from "./newYearArt";

/** Every sculpture is drawn in a box of this size, standing on SCULPTURE_GROUND. */
export const SCULPTURE_WIDTH = 200;
export const SCULPTURE_HEIGHT = 190;
const SCULPTURE_GROUND = 178;
/** Drawn larger than shown so edges stay sharp in the big box. */
const DETAIL = 3;

type Draw = (context: CanvasRenderingContext2D) => void;

export interface SnowSculpture {
  id: string;
  name: string;
  /** Adds the solid shape to the current path. */
  outline: Draw;
  /** Eyes, scarf and other finishing touches, added once the shape is complete. */
  finish: Draw;
}

function addOval(context: CanvasRenderingContext2D, x: number, y: number, radiusX: number, radiusY: number, tilt = 0) {
  context.moveTo(x + radiusX * Math.cos(tilt), y + radiusX * Math.sin(tilt));
  context.ellipse(x, y, radiusX, radiusY, tilt, 0, TAU);
}

function strokePath(context: CanvasRenderingContext2D, path: string, colour: string, width: number) {
  context.strokeStyle = colour;
  context.lineWidth = width;
  context.lineCap = "round";
  context.stroke(new Path2D(path));
}

const INK = "#1b1b22";

const snowman: SnowSculpture = {
  id: "snowman",
  name: "Snowman",
  outline: (context) => {
    addOval(context, 100, 140, 42, 39);
    addOval(context, 100, 86, 30, 28);
    addOval(context, 100, 44, 22, 21);
  },
  finish: (context) => {
    strokePath(context, "M72 84 38 62M50 70 42 78M128 84 162 60M150 68 160 74", "#6b4a2e", 4);
    fillCircle(context, 92, 40, 2.8, INK);
    fillCircle(context, 108, 40, 2.8, INK);
    fillPolygon(context, [[100, 45], [124, 50], [100, 52]], "#ef7d22");
    fillRoundRect(context, 78, 20, 44, 6, 3, INK);
    fillRoundRect(context, 86, 1, 28, 22, 3, INK);
    fillRoundRect(context, 86, 14, 28, 5, 0, COLOURS.berry);
    fillRoundRect(context, 78, 61, 44, 9, 5, COLOURS.berry);
    fillRoundRect(context, 108, 64, 10, 30, 4, COLOURS.berry);
    fillCircle(context, 100, 84, 3, INK);
    fillCircle(context, 100, 98, 3, INK);
  },
};

const tree: SnowSculpture = {
  id: "tree",
  name: "Christmas tree",
  outline: (context) => {
    [[14, 74, 30], [48, 122, 46], [86, 164, 62]].forEach(([top, base, halfWidth]) => {
      context.moveTo(100, top);
      context.lineTo(100 + halfWidth, base);
      context.quadraticCurveTo(100, base + 10, 100 - halfWidth, base);
      context.closePath();
    });
    context.rect(90, 160, 20, 18);
  },
  finish: (context) => {
    const baubles: Array<[number, number, string]> = [
      [88, 60, COLOURS.berry], [112, 66, COLOURS.deepGold], [76, 108, "#3a7bd5"],
      [104, 104, COLOURS.berry], [126, 112, "#1f9d55"], [62, 152, COLOURS.deepGold],
      [92, 146, "#1f9d55"], [118, 152, COLOURS.berry], [142, 156, "#3a7bd5"],
    ];
    baubles.forEach(([x, y, colour]) => {
      fillCircle(context, x, y, 6, colour);
      fillCircle(context, x - 2, y - 2, 1.8, "#ffffff");
    });
    context.save();
    context.translate(100, 12);
    for (let point = 0; point < 5; point++) {
      context.rotate(TAU / 5);
      fillPolygon(context, [[-5, 0], [0, -15], [5, 0]], COLOURS.deepGold);
    }
    fillCircle(context, 0, 0, 6, COLOURS.deepGold);
    context.restore();
  },
};

const cow: SnowSculpture = {
  id: "cow",
  name: "Cow",
  outline: (context) => {
    context.roundRect(48, 72, 100, 58, 26);
    addOval(context, 62, 76, 20, 17);
    [58, 76, 116, 134].forEach((x) => context.rect(x, 118, 12, 60));
    addOval(context, 34, 78, 21, 17, 0.5);
    addOval(context, 24, 92, 12, 10);
    addOval(context, 50, 58, 11, 5, 0.5);
  },
  finish: (context) => {
    strokePath(context, "M30 62Q18 50 26 38M42 60Q40 46 50 38", "#8a5c33", 5);
    strokePath(context, "M56 66Q62 92 48 100", COLOURS.berry, 6);
    strokePath(context, "M147 88Q164 100 158 128", "#b9cdc2", 5);
    fillCircle(context, 158, 131, 6, "#8a5c33");
    fillCircle(context, 48, 104, 7, COLOURS.deepGold);
    fillCircle(context, 30, 76, 3, INK);
    fillCircle(context, 18, 92, 1.8, "#8a5c5c");
    fillCircle(context, 24, 95, 1.8, "#8a5c5c");
    context.beginPath();
    addOval(context, 98, 92, 15, 11);
    addOval(context, 128, 106, 11, 8);
    context.fillStyle = "#b98a5a";
    context.fill();
  },
};

const tractor: SnowSculpture = {
  id: "tractor",
  name: "Tractor",
  outline: (context) => {
    addOval(context, 62, 138, 40, 40);
    addOval(context, 150, 154, 24, 24);
    context.rect(70, 92, 100, 48);
    context.rect(44, 40, 58, 9);
    context.rect(50, 46, 8, 56);
    context.rect(90, 46, 8, 50);
    context.rect(140, 56, 9, 40);
  },
  finish: (context) => {
    fillCircle(context, 62, 138, 18, COLOURS.berry);
    fillCircle(context, 62, 138, 7, COLOURS.deepGold);
    fillCircle(context, 150, 154, 11, COLOURS.berry);
    fillCircle(context, 150, 154, 4, COLOURS.deepGold);
    fillRoundRect(context, 118, 102, 38, 5, 2, COLOURS.berry);
    fillRoundRect(context, 118, 112, 38, 5, 2, COLOURS.berry);
    fillCircle(context, 170, 108, 6, COLOURS.deepGold);
    fillRoundRect(context, 42, 35, 62, 8, 4, COLOURS.berry);
  },
};

export const SNOW_SCULPTURES: readonly SnowSculpture[] = [snowman, tree, cow, tractor];

const silhouettes = new Map<string, HTMLCanvasElement>();

function silhouetteOf(sculpture: SnowSculpture): HTMLCanvasElement {
  let silhouette = silhouettes.get(sculpture.id);
  if (!silhouette) {
    silhouette = paintLayer(SCULPTURE_WIDTH, SCULPTURE_HEIGHT, DETAIL, (context) => {
      context.beginPath();
      sculpture.outline(context);
      context.fill();
    });
    silhouettes.set(sculpture.id, silhouette);
  }
  return silhouette;
}

// Paints a sculpture: a faint outline to aim for, then packed snow up to the current
// progress, then its finishing touches once it is complete.
export function paintSculpture(
  context: CanvasRenderingContext2D,
  sculpture: SnowSculpture,
  progress: number,
  x: number,
  y: number,
  scale: number,
) {
  const silhouette = silhouetteOf(sculpture);
  const stamp = (target: CanvasRenderingContext2D, offset = 0) =>
    target.drawImage(silhouette, offset, offset, SCULPTURE_WIDTH, SCULPTURE_HEIGHT);

  const shade = paintLayer(SCULPTURE_WIDTH, SCULPTURE_HEIGHT, DETAIL, (layer) => {
    stamp(layer);
    layer.globalCompositeOperation = "source-in";
    layer.fillStyle = COLOURS.snowShade;
    layer.fillRect(0, 0, SCULPTURE_WIDTH, SCULPTURE_HEIGHT);
    layer.globalCompositeOperation = "destination-out";
    stamp(layer, -5);
  });

  const packedSnow = paintLayer(SCULPTURE_WIDTH, SCULPTURE_HEIGHT, DETAIL, (layer) => {
    const isComplete = progress >= 1;
    const surface = SCULPTURE_GROUND + 2 - progress * 186;
    layer.beginPath();
    layer.moveTo(0, SCULPTURE_HEIGHT);
    for (let along = 0; along <= SCULPTURE_WIDTH; along += 8) {
      const bump = isComplete ? -20 : Math.sin(along * 0.09) * 4 + Math.sin(along * 0.23) * 2;
      layer.lineTo(along, surface + bump);
    }
    layer.lineTo(SCULPTURE_WIDTH, SCULPTURE_HEIGHT);
    layer.fill();
    layer.globalCompositeOperation = "source-in";
    stamp(layer);
    layer.fillStyle = COLOURS.snow;
    layer.fillRect(0, 0, SCULPTURE_WIDTH, SCULPTURE_HEIGHT);
    layer.globalCompositeOperation = "source-atop";
    layer.drawImage(shade, 0, 0, SCULPTURE_WIDTH, SCULPTURE_HEIGHT);
  });

  context.save();
  context.translate(x, y);
  context.scale(scale, scale);
  context.globalAlpha = 0.35;
  stamp(context);
  context.globalAlpha = 1;
  if (progress > 0) context.drawImage(packedSnow, 0, 0, SCULPTURE_WIDTH, SCULPTURE_HEIGHT);
  if (progress >= 1) sculpture.finish(context);
  context.restore();
}

// Night forest behind the sculpture, with a deep bank of snow to build from.
export function paintYard(context: CanvasRenderingContext2D, width: number, height: number, groundY: number) {
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, "#082b20");
  sky.addColorStop(1, "#2f8061");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  for (let star = 0; star < 40; star++) {
    fillCircle(context, (star * 97) % width, (star * 53) % (groundY * 0.6), 0.8 + (star % 3) * 0.5, "#ffe9b8aa");
  }
  drawPineForest(context, width, groundY + 6, groundY * 0.42);
  drawSnowBank(context, width, height, groundY - 2, 4, 130, 2, "#cfe3d7");
  drawSnowBank(context, width, height, groundY + 5, 4, 170, 5, "#f7fbf8");
}
