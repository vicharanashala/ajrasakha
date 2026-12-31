import {
  NEW_YEAR_COLOURS as COLOURS,
  TAU,
  clamp,
  drawPineForest,
  drawSnowBank,
  fillCentredText,
  fillCircle,
  fillPolygon,
  fillRoundRect,
  fitCanvas,
  lerp,
  paintLayer,
  seededRandom,
} from "./newYearArt";

// The strip along the foot of the page. The old year lies scattered in the snow. Santa
// picks it up digit by digit, and for each one a digit of the new year pops out of his sack.

const GROUND_HEIGHT = 34;
const TREE_HEIGHT = 46;
const WALK_SPEED = 62;
const PICK_SECONDS = 1.5;
/** Moments within one pick-up, from 0 to 1. */
const PICK = { grabs: 0.38, inSack: 0.78 };
const REACH = 22;
const RESET_PAUSE_SECONDS = 1.6;
const DIGIT_SPOTS = [0.18, 0.37, 0.56, 0.74];
const FOOTPRINT_GAP = 13;

interface ScatteredDigit {
  character: string;
  x: number;
  y: number;
  tilt: number;
}

interface Glint {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  age: number;
}

interface SantaPose {
  /** Step phase in radians. */
  stride: number;
  /** 0 is upright, 1 is fully bent down to the snow. */
  bend: number;
  /** 0 to 1 as the sack bounces after something drops in or pops out. */
  sackBounce: number;
  /** Digit in his hand, if any. */
  holding: string | null;
  /** 0 is in the snow, 1 is at the mouth of the sack. */
  lift: number;
}

export interface SantaSceneOptions {
  oldYear: number;
  newYear: number;
  /** Draws one still picture instead of the walk. */
  still: boolean;
}

const digitFont = (size: number) => `700 ${size}px "Berkshire Swash", Georgia, serif`;

// A rounded limb from one joint to the next.
function drawLimb(
  context: CanvasRenderingContext2D,
  points: ReadonlyArray<readonly [number, number]>,
  width: number,
  colour: string,
) {
  context.beginPath();
  points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
  context.strokeStyle = colour;
  context.lineWidth = width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.stroke();
}

function drawLeg(context: CanvasRenderingContext2D, swing: number, colour: string) {
  context.save();
  context.translate(0, -21);
  context.rotate(swing);
  drawLimb(context, [[0, 0], [0, 13]], 8, colour);
  fillRoundRect(context, -4.5, 11.5, 9, 4, 2, "#ffffff");
  fillRoundRect(context, -4.5, 14.5, 12.5, 6.5, 3, "#1b1b22");
  context.restore();
}

// Jute grain sack with a wheat ear on it, slung over his far shoulder.
function drawSack(context: CanvasRenderingContext2D, bounce: number) {
  context.save();
  context.translate(-19, -22);
  context.scale(1 + bounce * 0.1, 1 - bounce * 0.12);
  context.beginPath();
  context.moveTo(8, -27);
  context.bezierCurveTo(-8, -26, -23, -12, -20, 4);
  context.bezierCurveTo(-18, 15, 11, 15, 13, 3);
  context.bezierCurveTo(15, -8, 15, -20, 8, -27);
  context.fillStyle = "#cfa467";
  context.fill();
  context.save();
  context.clip();
  context.strokeStyle = "#b78a4d";
  context.lineWidth = 1;
  context.beginPath();
  for (let line = -34; line < 40; line += 5) {
    context.moveTo(line, -30);
    context.lineTo(line + 14, 18);
  }
  context.stroke();
  context.fillStyle = "#a97c4266";
  context.fillRect(-24, 5, 42, 12);
  context.restore();

  drawLimb(context, [[-4, 7], [-4, -10]], 1.6, "#7c5a22");
  [-10, -6, -2, 2].forEach((y) => {
    context.beginPath();
    context.ellipse(-6.6, y, 1.7, 3, -0.6, 0, TAU);
    context.ellipse(-1.4, y, 1.7, 3, 0.6, 0, TAU);
    context.fillStyle = COLOURS.deepGold;
    context.fill();
  });
  fillPolygon(context, [[2, -25], [12, -32], [16, -24], [9, -20]], "#cfa467");
  drawLimb(context, [[4, -23], [12, -22]], 3, COLOURS.berry);
  context.restore();
}

function drawHead(context: CanvasRenderingContext2D) {
  fillCircle(context, 5, -53, 8.5, "#f3c6a5");
  // Beard and moustache.
  context.beginPath();
  context.moveTo(-3, -54);
  context.bezierCurveTo(-6, -40, 5, -34, 12, -40);
  context.bezierCurveTo(16, -44, 15, -50, 13, -52);
  context.bezierCurveTo(9, -48, 1, -48, -3, -54);
  context.fillStyle = "#ffffff";
  context.fill();
  fillCircle(context, 13.6, -53, 2.5, "#e39a80");
  fillCircle(context, 9.5, -53.8, 1.3, "#1b1b22");
  // Hat with the tip hanging behind him.
  context.beginPath();
  context.moveTo(-4, -58);
  context.bezierCurveTo(-3, -74, 12, -74, 14, -60);
  context.closePath();
  context.fillStyle = COLOURS.berry;
  context.fill();
  drawLimb(context, [[2, -68], [-7, -66], [-11, -57]], 6, COLOURS.berry);
  fillCircle(context, -11.5, -54, 3.8, "#ffffff");
  fillRoundRect(context, -6, -61.5, 22, 5.5, 2.7, "#ffffff");
}

// Santa facing right, with his feet on (0, 0).
function drawSanta(context: CanvasRenderingContext2D, pose: SantaPose) {
  const swing = Math.sin(pose.stride) * 0.5;
  drawLeg(context, -swing, COLOURS.darkBerry);
  drawLeg(context, swing, COLOURS.berry);

  context.save();
  context.translate(0, -20 - Math.abs(Math.cos(pose.stride)) * 1.4);
  context.rotate(pose.bend * 0.85);
  context.translate(0, 20);
  drawSack(context, pose.sackBounce);

  // Coat with fur trim, belt and buckle.
  context.beginPath();
  context.moveTo(-8, -46);
  context.bezierCurveTo(-14, -36, -15, -26, -14, -19);
  context.lineTo(15, -19);
  context.bezierCurveTo(17, -30, 13, -40, 9, -46);
  context.closePath();
  context.fillStyle = COLOURS.berry;
  context.fill();
  fillRoundRect(context, -15.5, -22.5, 32, 6, 3, "#ffffff");
  fillRoundRect(context, -14, -32, 30, 4.5, 1, "#1b1b22");
  fillRoundRect(context, 5, -33, 7, 6.5, 1.5, COLOURS.deepGold);
  fillRoundRect(context, 7, -31.2, 3, 3, 0.5, "#1b1b22");
  drawHead(context);
  // Near arm, holding the neck of the sack over his shoulder.
  drawLimb(context, [[0, -41], [5, -34], [-3, -42]], 6.5, COLOURS.darkBerry);
  fillCircle(context, -5, -44, 3.8, "#1f7a4d");
  context.restore();

  // Reaching arm: down to the snow while bent, then back over to the sack.
  const shoulder = { x: 6 + pose.bend * 14, y: -40 + pose.bend * 9 };
  const idle = { x: 13 + Math.sin(pose.stride) * 6, y: -26 };
  const snow = { x: REACH + 4, y: -6 };
  const sackMouth = { x: -4, y: -66 };
  const arc = Math.sin(pose.lift * Math.PI) * 20;
  const target = pose.holding
    ? { x: lerp(snow.x, sackMouth.x, pose.lift) + arc, y: lerp(snow.y, sackMouth.y, pose.lift) }
    : { x: lerp(idle.x, snow.x, pose.bend), y: lerp(idle.y, snow.y, pose.bend) };
  const elbow = { x: (shoulder.x + target.x) / 2 + 3, y: (shoulder.y + target.y) / 2 + 3 };
  drawLimb(context, [[shoulder.x, shoulder.y], [elbow.x, elbow.y], [target.x, target.y]], 6.5, COLOURS.berry);
  fillCircle(context, target.x, target.y, 3.9, "#1f7a4d");
  if (pose.holding) {
    context.fillStyle = COLOURS.berry;
    context.font = digitFont(28);
    fillCentredText(context, pose.holding, target.x + 6, target.y - 9);
  }
}

// Draws the strip and keeps Santa walking until destroyed.
export function createSantaScene(
  canvas: HTMLCanvasElement,
  { oldYear, newYear, still }: SantaSceneOptions,
): { destroy: () => void } | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  const newDigits = [...String(newYear)];
  let width = 0;
  let height = 0;
  let scenery: HTMLCanvasElement | null = null;
  let scattered: ScatteredDigit[] = [];
  let frameId = 0;
  let lastFrameAt = 0;

  let santaX = 0;
  let stride = 0;
  let collected = 0;
  /** Progress of the current pick-up from 0 to 1, or null while walking. */
  let picking: number | null = null;
  let sackBounce = 0;
  let restSeconds = 0;
  let digitsAlpha = 1;
  /** Seconds since each new digit popped out. */
  let popped: number[] = [];
  let glints: Glint[] = [];
  let footprints: number[] = [];

  const groundY = () => height - GROUND_HEIGHT;
  const walkY = () => groundY() + 17;

  const restart = () => {
    santaX = -70;
    collected = 0;
    picking = null;
    popped = [];
    footprints = [];
    digitsAlpha = 0;
  };

  const layOut = () => {
    const size = fitCanvas(canvas, context);
    width = size.width;
    height = size.height;
    const random = seededRandom(7);
    scattered = [...String(oldYear)].map((character, index) => ({
      character,
      x: width * (DIGIT_SPOTS[index] + (random() - 0.5) * 0.03),
      y: groundY() + 9 + random() * 7,
      tilt: (random() - 0.5) * 0.95,
    }));
    scenery = paintLayer(width, height, size.ratio, (layer) => {
      const ground = groundY();
      // Fades the page out behind the trees, so its text never tangles with them.
      const fade = layer.createLinearGradient(0, ground - TREE_HEIGHT - 14, 0, ground - 6);
      fade.addColorStop(0, "#143d2d00");
      fade.addColorStop(1, "#143d2d");
      layer.fillStyle = fade;
      layer.fillRect(0, ground - TREE_HEIGHT - 14, width, TREE_HEIGHT + 40);
      drawPineForest(layer, width, ground + 6, TREE_HEIGHT);
      drawSnowBank(layer, width, height, ground, 3, 160, 2, "#cfe3d7");
      drawSnowBank(layer, width, height, ground + 6, 2.5, 210, 6, "#f7fbf8");
      // Young rabi wheat showing through the snow.
      layer.lineWidth = 1.6;
      layer.lineCap = "round";
      for (let x = 20; x < width; x += 34 + random() * 70) {
        const y = height - 3 - random() * 5;
        layer.strokeStyle = random() > 0.4 ? "#4f9f4a" : "#76b85a";
        layer.beginPath();
        [-4, 0, 4].forEach((lean) => {
          layer.moveTo(x + lean * 0.4, y);
          layer.quadraticCurveTo(x + lean * 0.5, y - 5, x + lean, y - 7 - random() * 4);
        });
        layer.stroke();
      }
    });
  };

  const popNextDigit = () => {
    popped.push(0);
    sackBounce = 1;
    for (let index = 0; index < 9; index++) {
      const angle = -Math.PI * (0.15 + (index / 8) * 0.7);
      glints.push({
        x: santaX - 14,
        y: walkY() - 62,
        velocityX: Math.cos(angle) * 52,
        velocityY: Math.sin(angle) * 62,
        age: 0,
      });
    }
  };

  const advance = (seconds: number) => {
    sackBounce = Math.max(0, sackBounce - seconds * 3.2);
    popped = popped.map((age) => age + seconds);
    digitsAlpha = Math.min(1, digitsAlpha + seconds * 1.2);

    if (restSeconds > 0) {
      restSeconds -= seconds;
      if (restSeconds <= 0) restart();
      return;
    }

    if (picking !== null) {
      const before = picking;
      picking += seconds / PICK_SECONDS;
      if (before < PICK.inSack && picking >= PICK.inSack) popNextDigit();
      if (picking >= 1) {
        picking = null;
        collected += 1;
      }
      return;
    }

    santaX += WALK_SPEED * seconds;
    stride += seconds * 7.4;
    if (santaX - (footprints.at(-1) ?? -Infinity) > FOOTPRINT_GAP) footprints.push(santaX);
    if (footprints.length > 26) footprints.shift();

    const next = scattered[collected];
    if (next && santaX + REACH >= next.x) picking = 0;
    if (santaX > width + 130) restSeconds = RESET_PAUSE_SECONDS;
  };

  const drawScattered = () => {
    context.font = digitFont(36);
    scattered.forEach(({ character, x, y, tilt }, index) => {
      const isGone = index < collected || (index === collected && (picking ?? 0) >= PICK.grabs);
      if (isGone) return;
      context.save();
      context.globalAlpha = digitsAlpha;
      context.translate(x, y);
      context.rotate(tilt);
      context.fillStyle = COLOURS.darkBerry;
      fillCentredText(context, character, 1, -4);
      context.fillStyle = COLOURS.berry;
      fillCentredText(context, character, 0, -5.5);
      context.restore();
      // A little drift over its foot, so it looks half buried.
      context.save();
      context.globalAlpha = digitsAlpha;
      context.beginPath();
      context.ellipse(x, y + 9, 18, 4, 0, 0, TAU);
      context.fillStyle = "#f7fbf8";
      context.fill();
      context.restore();
    });
  };

  // The new year rides above the sack like a row of balloons.
  const drawNewDigits = () => {
    popped.forEach((age, index) => {
      const rise = 1 - Math.exp(-4.5 * age) * Math.cos(9 * age);
      const bob = Math.sin(age * 2.6 + index) * 2.5;
      const from = { x: santaX - 12, y: walkY() - 60 };
      const x = lerp(from.x, santaX - 62 + index * 21, rise);
      const y = lerp(from.y, walkY() - 92 + bob, rise);
      context.strokeStyle = "#ffffff88";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(from.x, from.y + 4);
      context.quadraticCurveTo(x, from.y - 6, x, y + 11);
      context.stroke();
      context.font = digitFont(30 * clamp(0.3 + age * 3));
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.lineJoin = "round";
      context.lineWidth = 5;
      context.strokeStyle = COLOURS.nightGreen;
      context.strokeText(newDigits[index], x, y);
      context.fillStyle = COLOURS.deepGold;
      context.fillText(newDigits[index], x, y);
    });
  };

  const drawGlints = (seconds: number) => {
    glints = glints.filter((glint) => {
      glint.age += seconds;
      if (glint.age > 0.7) return false;
      glint.velocityY += 60 * seconds;
      glint.x += glint.velocityX * seconds;
      glint.y += glint.velocityY * seconds;
      context.globalAlpha = 1 - glint.age / 0.7;
      fillCircle(context, glint.x, glint.y, 2, COLOURS.gold);
      return true;
    });
    context.globalAlpha = 1;
  };

  const currentPose = (): SantaPose => {
    const progress = picking ?? 0;
    const isHolding = progress >= PICK.grabs && progress < PICK.inSack;
    const down = clamp(progress / PICK.grabs);
    const up = clamp((progress - PICK.grabs) / (PICK.inSack - PICK.grabs));
    const bend = picking === null ? 0 : Math.sin((down * Math.PI) / 2) * (1 - up);
    return {
      stride: picking === null ? stride : 0,
      bend,
      sackBounce,
      holding: isHolding ? (scattered[collected]?.character ?? null) : null,
      lift: up,
    };
  };

  const draw = (seconds: number) => {
    context.clearRect(0, 0, width, height);
    if (scenery) context.drawImage(scenery, 0, 0, width, height);
    footprints.forEach((x, index) => {
      context.globalAlpha = ((index + 1) / footprints.length) * 0.55;
      context.beginPath();
      context.ellipse(x - 4, walkY() + (index % 2 ? 1.5 : -1.5), 4, 1.6, 0, 0, TAU);
      context.fillStyle = "#a9cfbb";
      context.fill();
    });
    context.globalAlpha = 1;
    drawScattered();
    drawNewDigits();
    context.save();
    context.translate(santaX, walkY());
    drawSanta(context, currentPose());
    context.restore();
    drawGlints(seconds);
  };

  const showStill = () => {
    santaX = width * 0.3;
    collected = scattered.length;
    popped = newDigits.map(() => 5);
    draw(0);
  };

  const tick = (now: number) => {
    const seconds = Math.min((now - lastFrameAt) / 1000, 0.05);
    lastFrameAt = now;
    advance(seconds);
    draw(seconds);
    frameId = requestAnimationFrame(tick);
  };

  const handleResize = () => {
    layOut();
    if (still) showStill();
  };
  const observer = new ResizeObserver(handleResize);
  layOut();
  restart();
  observer.observe(canvas);

  if (still) {
    // Drawn again once the digit font has arrived.
    showStill();
    void document.fonts?.ready.then(showStill);
  } else {
    lastFrameAt = performance.now();
    frameId = requestAnimationFrame(tick);
  }

  return {
    destroy: () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    },
  };
}
