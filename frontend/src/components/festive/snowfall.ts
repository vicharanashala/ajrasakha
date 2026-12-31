import {
  NEW_YEAR_COLOURS as COLOURS,
  TAU,
  clamp,
  fillCircle,
  fitCanvas,
  lerp,
  randomBetween,
} from "./newYearArt";

// Snow that falls behind the page, settles on the top edge of cards and tables, and can
// be brushed into a snowball and thrown. Nothing here ever takes a click.

/** Cards and tables found by their shadcn slot, plus anything marked by hand. */
const LEDGE_SELECTOR = '[data-slot="card"], [data-slot="table-container"], [data-snow-ledge]';
/** Overlays sit above the snow, so nothing inside them collects any. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]';
const RESCAN_MS = 600;
const MAX_LEDGES = 40;
const MIN_LEDGE_WIDTH = 160;
const MIN_LEDGE_HEIGHT = 44;
/** Distance between two height samples along a ledge. */
const SAMPLE_PX = 6;
const MAX_DEPTH = 13;
const FLAKE_AREA_PX = 13000;
const MAX_FLAKES = 110;

/** Snow that must be swept in one go before a ball forms, so just crossing a card never makes one. */
const SNOW_TO_START_BALL = 420;
const MAX_BALL_SNOW = 2400;
const MAX_BALL_RADIUS = 26;
const SWEEP_MEMORY_MS = 700;
const THROW_SPEED = 3;
const DROP_AFTER_MS = 4000;
/** A pointer that has rested this long before letting go drops the ball instead of throwing it. */
const RELEASE_MEMORY_MS = 120;
const SPLAT_MS = 3000;

interface Flake {
  x: number;
  y: number;
  radius: number;
  speed: number;
  sway: number;
}

interface Ledge {
  element: HTMLElement;
  clippers: HTMLElement[];
  heights: Float32Array | null;
  phase: number;
  left: number;
  width: number;
  top: number;
  bottom: number;
  depth: number;
  visible: boolean;
}

interface Ball {
  x: number;
  y: number;
  radius: number;
  snow: number;
  spin: number;
}

interface ThrownBall extends Ball {
  velocityX: number;
  velocityY: number;
  age: number;
}

interface Splat {
  ledge: Ledge;
  x: number;
  y: number;
  radius: number;
  age: number;
  blobs: Array<{ x: number; y: number; radius: number }>;
}

interface Crumb {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  radius: number;
  age: number;
  life: number;
}

export interface BallPosition {
  x: number;
  y: number;
  radius: number;
}

export interface SnowfallOptions {
  /** Turns off falling flakes and leaves only settled snow. */
  still: boolean;
  canPlay: () => boolean;
  /** Offers a carried, dropped or thrown ball to the page. Returning true uses the ball up. */
  onCatch: (ball: BallPosition) => boolean;
  /** A window lying on the page. It hides the settled snow of everything beneath it. */
  findCover: () => HTMLElement | null;
}

export interface Snowfall {
  /** Puts a full snowball in the user's hand until they let go of the pointer. */
  pickUp: (x: number, y: number) => void;
  destroy: () => void;
}

function drawBall(context: CanvasRenderingContext2D, { x, y, radius, spin }: Ball) {
  fillCircle(context, x, y + 1.5, radius + 0.7, COLOURS.snowShade);
  fillCircle(context, x, y, radius, COLOURS.snow);
  context.save();
  context.beginPath();
  context.arc(x, y, radius, 0, TAU);
  context.clip();
  // Shaded lower right side: everything outside a circle that sits up and to the left.
  context.beginPath();
  context.arc(x - radius * 0.42, y - radius * 0.5, radius * 1.32, 0, TAU);
  context.rect(x + radius * 2, y - radius * 2, -radius * 4, radius * 4);
  context.globalAlpha = 0.7;
  context.fillStyle = COLOURS.snowShade;
  context.fill("evenodd");
  context.globalAlpha = 0.55;
  for (let speck = 0; speck < 5; speck++) {
    const angle = spin + (speck * TAU) / 5;
    fillCircle(context, x + Math.cos(angle) * radius * 0.6, y + Math.sin(angle) * radius * 0.6, radius * 0.075, COLOURS.snowShade);
  }
  context.restore();
}

// Runs the snow on two canvases: flakes behind the page, everything else in front of it.
export function createSnowfall(
  frontCanvas: HTMLCanvasElement,
  backCanvas: HTMLCanvasElement,
  { still, canPlay, onCatch, findCover }: SnowfallOptions,
): Snowfall | null {
  const front = frontCanvas.getContext("2d");
  const back = backCanvas.getContext("2d");
  if (!front || !back) return null;

  let width = 0;
  let height = 0;
  let ledges: Ledge[] = [];
  let flakes: Flake[] = [];
  let crumbs: Crumb[] = [];
  let thrown: ThrownBall[] = [];
  let splats: Splat[] = [];
  let ball: Ball | null = null;
  /** True while a ball picked up from the window is held with the pointer pressed. */
  let isHeld = false;
  let cover: DOMRect | null = null;
  let frameId = 0;
  let lastFrameAt = performance.now();
  let lastScanAt = -Infinity;
  let sweptSnow = 0;
  let lastSweepAt = 0;
  const pointer = { x: -1, y: -1, velocityX: 0, velocityY: 0, movedAt: 0, isKnown: false };

  const createFlake = (anywhere: boolean): Flake => {
    const nearness = randomBetween(0.4, 1);
    return {
      x: Math.random() * (width + 60) - 30,
      y: anywhere ? Math.random() * height : -10,
      radius: 0.8 + nearness * 1.8,
      speed: 0.02 + nearness * 0.04,
      sway: Math.random() * TAU,
    };
  };

  const resize = () => {
    const size = fitCanvas(frontCanvas, front);
    fitCanvas(backCanvas, back);
    width = size.width;
    height = size.height;
    const count = still ? 0 : Math.min(MAX_FLAKES, Math.round((width * height) / FLAKE_AREA_PX));
    flakes = Array.from({ length: count }, () => createFlake(true));
  };

  // Scroll areas and rounded wrappers cut content off, and must cut its snow off too.
  const findClippers = (element: HTMLElement): HTMLElement[] => {
    const clippers: HTMLElement[] = [];
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (overflowX !== "visible" || overflowY !== "visible") clippers.push(parent);
    }
    return clippers;
  };

  // Snow must not cover whatever sits just above the ledge, so it only fills the gap.
  const depthFor = (element: HTMLElement, top: number): number => {
    const above = element.previousElementSibling?.getBoundingClientRect();
    if (!above || above.height === 0 || above.bottom > top + 1) return MAX_DEPTH;
    return clamp(top - above.bottom - 2, 0, MAX_DEPTH);
  };

  const scan = () => {
    const known = new Map(ledges.map((ledge) => [ledge.element, ledge]));
    ledges = [];
    for (const element of document.querySelectorAll<HTMLElement>(LEDGE_SELECTOR)) {
      if (ledges.length >= MAX_LEDGES) break;
      const isMarked = "snowLedge" in element.dataset;
      // A card inside a card stays clean unless it is marked, otherwise pages get cluttered.
      if (!isMarked && element.parentElement?.closest(LEDGE_SELECTOR)) continue;
      if (element.closest(OVERLAY_SELECTOR)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < MIN_LEDGE_WIDTH || rect.height < MIN_LEDGE_HEIGHT) continue;
      if (rect.bottom < -height || rect.top > height * 2) continue;

      const ledge = known.get(element) ?? {
        element,
        clippers: [],
        heights: null,
        phase: Math.random() * 9,
        left: 0,
        width: 0,
        top: 0,
        bottom: 0,
        depth: 0,
        visible: false,
      };
      ledge.clippers = findClippers(element);
      ledge.depth = depthFor(element, rect.top);
      ledges.push(ledge);
    }
    splats = splats.filter((splat) => splat.ledge.element.isConnected);
  };

  const measure = (ledge: Ledge) => {
    const rect = ledge.element.getBoundingClientRect();
    let { left, right } = rect;
    let isCut = false;
    for (const clipper of ledge.clippers) {
      const clip = clipper.getBoundingClientRect();
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
      if (rect.top < clip.top - 1 || rect.top > clip.bottom) isCut = true;
    }
    ledge.left = left;
    ledge.width = right - left;
    ledge.top = rect.top;
    ledge.bottom = rect.bottom;
    ledge.visible = !isCut && ledge.width >= 60 && ledge.depth > 2 && rect.top > 0 && rect.top < height + 20;

    const samples = Math.ceil(ledge.width / SAMPLE_PX) + 1;
    if (ledge.visible && ledge.heights?.length !== samples) {
      ledge.heights = Float32Array.from({ length: samples }, (_, index) => {
        const wave = Math.sin(index * 0.13 + ledge.phase) * 0.2 + Math.sin(index * 0.37 + ledge.phase * 3) * 0.12;
        return ledge.depth * (0.5 + wave);
      });
    }
  };

  const settle = (ledge: Ledge, x: number, amount: number) => {
    const heights = ledge.heights;
    if (!heights) return;
    const middle = Math.round((x - ledge.left) / SAMPLE_PX);
    [0.25, 0.6, 1, 0.6, 0.25].forEach((share, offset) => {
      const index = middle + offset - 2;
      if (index < 0 || index >= heights.length) return;
      heights[index] = Math.min(ledge.depth, heights[index] + amount * share);
    });
  };

  // Lets steep spots slump a little, so brushed gaps close with a soft slope.
  const relax = (heights: Float32Array) => {
    for (let index = 1 + Math.floor(Math.random() * 7); index < heights.length - 1; index += 7) {
      heights[index] += ((heights[index - 1] + heights[index + 1]) / 2 - heights[index]) * 0.2;
    }
  };

  const scatterCrumbs = (x: number, y: number, count: number, speed: number) => {
    if (still) return;
    for (let index = 0; index < count; index++) {
      const angle = Math.random() * TAU;
      const velocity = speed * randomBetween(0.35, 1.1);
      crumbs.push({
        x,
        y,
        velocityX: Math.cos(angle) * velocity,
        velocityY: Math.sin(angle) * velocity,
        radius: randomBetween(1.2, 3.4),
        age: 0,
        life: randomBetween(350, 700),
      });
    }
  };

  const isUnderCover = (x: number, y: number) =>
    cover !== null &&
    x > cover.left && x < cover.right && y > cover.top && y < cover.bottom;

  const brush = (x: number, y: number, now: number) => {
    if ((ball && ball.snow >= MAX_BALL_SNOW) || isUnderCover(x, y)) return;
    const reach = 12 + (ball ? ball.radius * 0.5 : 0);
    let gathered = 0;
    for (const { visible, heights, left, width: ledgeWidth, top, depth } of ledges) {
      if (!visible || !heights) continue;
      if (x < left - 8 || x > left + ledgeWidth + 8 || y < top - depth - 10 || y > top + 12) continue;
      const first = Math.max(0, Math.floor((x - reach - left) / SAMPLE_PX));
      const last = Math.min(heights.length - 1, Math.ceil((x + reach - left) / SAMPLE_PX));
      for (let index = first; index <= last; index++) {
        const taken = heights[index] * 0.55;
        heights[index] -= taken;
        gathered += taken * SAMPLE_PX;
      }
      if (gathered > 24) scatterCrumbs(x, top - 4, 1, 0.09);
    }
    if (gathered < 3) return;

    if (ball) {
      ball.snow += gathered * 1.3;
      return;
    }
    sweptSnow = now - lastSweepAt > SWEEP_MEMORY_MS ? gathered : sweptSnow + gathered;
    lastSweepAt = now;
    if (sweptSnow < SNOW_TO_START_BALL) return;
    ball = { x: x + 14, y: y + 16, radius: 0, snow: sweptSnow, spin: 0 };
    sweptSnow = 0;
  };

  const throwBall = (velocityX: number, velocityY: number) => {
    if (!ball) return;
    thrown.push({ ...ball, velocityX, velocityY, age: 0 });
    ball = null;
    isHeld = false;
  };

  const throwWithPointer = () =>
    throwBall(clamp(pointer.velocityX, -4, 4) * 0.42, clamp(pointer.velocityY, -4, 4) * 0.42);

  const handlePointerMove = (event: PointerEvent) => {
    const now = performance.now();
    const elapsed = Math.max(4, now - pointer.movedAt);
    const { clientX, clientY } = event;
    const from = pointer.isKnown ? { x: pointer.x, y: pointer.y } : { x: clientX, y: clientY };
    pointer.velocityX = lerp(pointer.velocityX, (clientX - from.x) / elapsed, 0.45);
    pointer.velocityY = lerp(pointer.velocityY, (clientY - from.y) / elapsed, 0.45);
    Object.assign(pointer, { x: clientX, y: clientY, movedAt: now, isKnown: true });
    if (!canPlay()) return;

    const steps = Math.min(12, Math.max(1, Math.ceil(Math.hypot(clientX - from.x, clientY - from.y) / 12)));
    for (let step = 1; step <= steps; step++) {
      brush(lerp(from.x, clientX, step / steps), lerp(from.y, clientY, step / steps), now);
    }

    const isFlicked = Math.hypot(pointer.velocityX, pointer.velocityY) > THROW_SPEED;
    if (ball && !isHeld && ball.radius > 9 && isFlicked) throwWithPointer();
  };

  // Letting go over the window packs the snow. Anywhere else it flies off across the page.
  const handlePointerUp = () => {
    if (!ball || !isHeld) return;
    if (onCatch(ball)) {
      scatterCrumbs(ball.x, ball.y, 14, 0.18);
      ball = null;
      isHeld = false;
      return;
    }
    const isResting = performance.now() - pointer.movedAt > RELEASE_MEMORY_MS;
    if (isResting) throwBall(0, 0);
    else throwWithPointer();
  };

  const drawFlake = (flake: Flake, elapsed: number) => {
    const before = flake.y;
    flake.y += flake.speed * elapsed;
    flake.sway += elapsed * 0.0011;
    flake.x += Math.sin(flake.sway) * 0.014 * elapsed;
    for (const ledge of ledges) {
      if (!ledge.visible || !ledge.heights || flake.x <= ledge.left || flake.x >= ledge.left + ledge.width) continue;
      const surface = ledge.top - (ledge.heights[Math.round((flake.x - ledge.left) / SAMPLE_PX)] ?? 0);
      if (before > surface || flake.y < surface) continue;
      settle(ledge, flake.x, flake.radius * 1.4);
      Object.assign(flake, createFlake(false));
      return;
    }
    if (flake.y > height + 8) Object.assign(flake, createFlake(false));
    fillCircle(back, flake.x, flake.y, flake.radius, "#ffffff");
  };

  // Snow resting on one top edge: a shaded base with a bright cap on it.
  const drawCap = (ledge: Ledge) => {
    const heights = ledge.heights;
    if (!heights) return;
    const right = ledge.left + ledge.width;
    const xAt = (index: number) => Math.min(ledge.left + index * SAMPLE_PX, right);
    const roundedEnd = (index: number) => {
      const distance = Math.min(index, heights.length - 1 - index) * SAMPLE_PX;
      return distance >= 14 ? 1 : Math.sqrt(1 - (1 - distance / 14) ** 2);
    };
    const trace = (overhang: number) => {
      front.beginPath();
      front.moveTo(ledge.left, ledge.top + 1);
      let previousX = ledge.left;
      let previousY = ledge.top;
      heights.forEach((depth, index) => {
        const x = xAt(index);
        const y = ledge.top - depth * roundedEnd(index);
        front.quadraticCurveTo(previousX, previousY, (previousX + x) / 2, (previousY + y) / 2);
        previousX = x;
        previousY = y;
      });
      front.lineTo(right, ledge.top + 1);
      for (let index = heights.length - 1; index >= 0; index--) {
        const wave = heights[index] > 1.5 ? 1.2 + overhang + Math.sin(index * 0.6 + ledge.phase) * 1.1 : 0.5;
        front.lineTo(xAt(index), ledge.top + wave);
      }
      front.closePath();
    };
    trace(1.5);
    front.fillStyle = COLOURS.snowShade;
    front.fill();
    trace(-1.3);
    front.fillStyle = COLOURS.snow;
    front.fill();
  };

  const hit = (ledge: Ledge, snowball: ThrownBall) => {
    scatterCrumbs(snowball.x, snowball.y, 20, 0.32);
    splats.push({
      ledge,
      x: snowball.x - ledge.left,
      y: snowball.y - ledge.top,
      radius: snowball.radius,
      age: 0,
      blobs: Array.from({ length: 11 }, (_, index) => {
        const angle = (index / 11) * TAU + Math.random() * 0.4;
        const distance = randomBetween(0.7, 1.6);
        return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, radius: randomBetween(0.18, 0.5) };
      }),
    });
  };

  const drawThrown = (snowball: ThrownBall, elapsed: number): boolean => {
    snowball.age += elapsed;
    snowball.velocityY += 0.0016 * elapsed;
    snowball.x += snowball.velocityX * elapsed;
    snowball.y += snowball.velocityY * elapsed;
    snowball.spin += snowball.velocityX * elapsed * 0.03;
    if (snowball.y > height + 60 || snowball.x < -60 || snowball.x > width + 60) return false;
    if (onCatch(snowball)) {
      scatterCrumbs(snowball.x, snowball.y, 14, 0.18);
      return false;
    }
    if (snowball.age > 110 && !isUnderCover(snowball.x, snowball.y)) {
      const target = ledges.find(
        (ledge) =>
          ledge.visible &&
          snowball.x > ledge.left &&
          snowball.x < ledge.left + ledge.width &&
          snowball.y > ledge.top &&
          snowball.y < ledge.bottom,
      );
      if (target) {
        hit(target, snowball);
        return false;
      }
    }
    drawBall(front, snowball);
    return true;
  };

  const drawSplat = (splat: Splat, elapsed: number): boolean => {
    splat.age += elapsed;
    if (splat.age > SPLAT_MS) return false;
    if (!splat.ledge.visible) return true;
    const x = splat.ledge.left + splat.x;
    const y = splat.ledge.top + splat.y + (splat.age / SPLAT_MS) ** 2 * 24;
    front.globalAlpha = clamp((SPLAT_MS - splat.age) / 900) * 0.95;
    for (const [scale, colour, drop] of [[1.2, COLOURS.snowShade, 1.5], [1.1, COLOURS.snow, 0]] as const) {
      fillCircle(front, x, y + drop, splat.radius * 0.95 * scale, colour);
      splat.blobs.forEach((blob) =>
        fillCircle(front, x + blob.x * splat.radius, y + blob.y * splat.radius + drop, blob.radius * splat.radius * scale, colour),
      );
    }
    front.globalAlpha = 1;
    return true;
  };

  const drawCrumb = (crumb: Crumb, elapsed: number): boolean => {
    crumb.age += elapsed;
    if (crumb.age > crumb.life) return false;
    crumb.velocityY += 0.0006 * elapsed;
    crumb.x += crumb.velocityX * elapsed;
    crumb.y += crumb.velocityY * elapsed;
    front.globalAlpha = 1 - crumb.age / crumb.life;
    fillCircle(front, crumb.x, crumb.y, crumb.radius, COLOURS.snow);
    front.globalAlpha = 1;
    return true;
  };

  const carryBall = (now: number) => {
    if (!ball) return;
    if (!canPlay()) {
      ball = null;
      isHeld = false;
      return;
    }
    ball.radius = lerp(ball.radius, Math.min(MAX_BALL_RADIUS, Math.sqrt(ball.snow / Math.PI)), 0.2);
    // Kept below and to the right of the cursor so it never hides what is being pointed at.
    const nextX = lerp(ball.x, pointer.x + ball.radius * 0.6 + 9, 0.4);
    ball.spin += (nextX - ball.x) / Math.max(8, ball.radius);
    ball.x = nextX;
    ball.y = lerp(ball.y, pointer.y + ball.radius * 0.6 + 12, 0.4);
    if (!isHeld && onCatch(ball)) {
      scatterCrumbs(ball.x, ball.y, 14, 0.18);
      ball = null;
      return;
    }
    drawBall(front, ball);
    if (!isHeld && now - pointer.movedAt > DROP_AFTER_MS) throwBall(0, 0);
  };

  const tick = (now: number) => {
    const elapsed = Math.min(40, now - lastFrameAt);
    lastFrameAt = now;
    if (now - lastScanAt > RESCAN_MS) {
      lastScanAt = now;
      scan();
    }
    ledges.forEach(measure);
    cover = findCover()?.getBoundingClientRect() ?? null;

    back.clearRect(0, 0, width, height);
    front.clearRect(0, 0, width, height);
    back.globalAlpha = 0.9;
    flakes.forEach((flake) => drawFlake(flake, elapsed));
    front.save();
    if (cover) {
      // Everything except the window, so snow from the cards under it stays under it.
      front.beginPath();
      front.rect(0, 0, width, height);
      front.rect(cover.left, cover.top, cover.width, cover.height);
      front.clip("evenodd");
    }
    for (const ledge of ledges) {
      if (!ledge.visible || !ledge.heights) continue;
      relax(ledge.heights);
      drawCap(ledge);
    }
    splats = splats.filter((splat) => drawSplat(splat, elapsed));
    front.restore();
    thrown = thrown.filter((snowball) => drawThrown(snowball, elapsed));
    crumbs = crumbs.filter((crumb) => drawCrumb(crumb, elapsed));
    carryBall(now);
    frameId = requestAnimationFrame(tick);
  };

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(frontCanvas);
  if (!still) {
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  }
  frameId = requestAnimationFrame(tick);

  return {
    pickUp: (x, y) => {
      if (still || !canPlay()) return;
      Object.assign(pointer, { x, y, velocityX: 0, velocityY: 0, movedAt: performance.now(), isKnown: true });
      ball = { x, y, radius: MAX_BALL_RADIUS * 0.6, snow: MAX_BALL_SNOW, spin: 0 };
      isHeld = true;
    },
    destroy: () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    },
  };
}
