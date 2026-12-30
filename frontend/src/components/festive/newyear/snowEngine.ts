// Canvas snowfall in three depths, plus powder puffs for things landing in the snow.

const FRAME_MS = 1000 / 60;
const MAX_PIXEL_RATIO = 2;
const PUFF_PARTICLES = 26;

interface Flake {
  x: number;
  y: number;
  radius: number;
  phase: number;
}

interface Powder {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  radius: number;
  alpha: number;
}

export interface SnowOptions {
  colour: string;
  /** Screen area in square pixels for each flake; lower means heavier snow. */
  areaPerFlake: number;
  maxRadius: number;
}

export interface SnowEngine {
  puff: (x: number, y: number) => void;
  destroy: () => void;
}

// Starts snowfall on a full-screen canvas and returns controls for it.
export function createSnowEngine(canvas: HTMLCanvasElement, options: SnowOptions): SnowEngine | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  let flakes: Flake[] = [];
  let powder: Powder[] = [];
  let lastFrameAt = performance.now();
  let frameId = 0;

  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    canvas.width = Math.floor(window.innerWidth * ratio);
    canvas.height = Math.floor(window.innerHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const count = Math.round((window.innerWidth * window.innerHeight) / options.areaPerFlake);
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      // Squaring keeps most flakes small and distant.
      radius: 0.8 + Math.random() ** 2 * options.maxRadius,
      phase: Math.random() * Math.PI * 2,
    }));
  };
  resize();
  window.addEventListener("resize", resize);

  const dot = (x: number, y: number, radius: number) => {
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  };

  const tick = (now: number) => {
    const step = Math.min((now - lastFrameAt) / FRAME_MS, 3);
    lastFrameAt = now;
    context.clearRect(0, 0, window.innerWidth, window.innerHeight);
    context.fillStyle = options.colour;

    for (const flake of flakes) {
      flake.y += (0.35 + flake.radius * 0.28) * step;
      flake.x += Math.sin(now / 1500 + flake.phase) * 0.35 * step;
      if (flake.y > window.innerHeight + flake.radius) {
        flake.y = -flake.radius;
        flake.x = Math.random() * window.innerWidth;
      }
      context.globalAlpha = 0.9 - (flake.radius / (options.maxRadius + 1)) * 0.4;
      dot(flake.x, flake.y, flake.radius);
    }

    powder = powder.filter((grain) => {
      grain.x += grain.velocityX * step;
      grain.y += grain.velocityY * step;
      grain.velocityY += 0.09 * step;
      grain.alpha -= 0.02 * step;
      if (grain.alpha <= 0) return false;
      context.globalAlpha = grain.alpha;
      dot(grain.x, grain.y, grain.radius);
      return true;
    });

    context.globalAlpha = 1;
    frameId = requestAnimationFrame(tick);
  };
  frameId = requestAnimationFrame(tick);

  return {
    puff: (x, y) => {
      for (let index = 0; index < PUFF_PARTICLES; index++) {
        const direction = Math.random() * 2 - 1;
        powder.push({
          x: x + direction * 40,
          y,
          velocityX: direction * 4,
          velocityY: -1 - Math.random() * 3,
          radius: 2 + Math.random() * 6,
          alpha: 0.9,
        });
      }
    },
    destroy: () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("resize", resize);
    },
  };
}
