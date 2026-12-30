import type { CSSProperties } from "react";

type LayerStyle = CSSProperties & { "--shift": string };

// Deterministic pseudo-random spread, so the sky looks the same on every render.
const spread = (index: number, step: number) => (index * step) % 1;

const STARS = Array.from({ length: 90 }, (_, index) => ({
  x: spread(index + 1, 0.6180339) * 1600,
  y: spread(index + 1, 0.7548776) ** 1.4 * 520,
  radius: 0.7 + spread(index + 1, 0.4142135) * 1.6,
  delay: -spread(index + 1, 0.3247179) * 4,
}));

const LIGHT_COLOURS = ["#ffd97a", "#ff6b78", "#7fe0bd", "#ffffff"];
const TREE_LIGHTS = [
  [-9, -84], [8, -76], [-18, -58], [2, -54], [20, -46], [-26, -28], [-6, -30], [14, -20], [30, -10], [-20, -8],
] as const;

const TREES = [
  { x: 95, y: 742, scale: 1.25 },
  { x: 205, y: 728, scale: 0.85 },
  { x: 330, y: 738, scale: 1.05 },
  { x: 1180, y: 726, scale: 0.8 },
  { x: 1290, y: 738, scale: 1.2 },
  { x: 1420, y: 728, scale: 0.9 },
  { x: 1530, y: 744, scale: 1.4 },
];

const HOUSES = [
  { x: 470, y: 662, scale: 0.8 },
  { x: 548, y: 668, scale: 1 },
  { x: 1010, y: 664, scale: 0.9 },
  { x: 1092, y: 662, scale: 0.75 },
];

// Fir tree with snow on its branches and twinkling lights.
function LitTree({ x, y, scale }: { x: number; y: number; scale: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path fill="#0a3a3a" d="M0-122 25-78H14L36-40H20L46 4H-46L-20-40H-36L-14-78H-25Z" />
      <path
        fill="#e3f2ef"
        d="M0-122 14-97Q6-91 0-99-6-90-14-97ZM-20-40H-36L-28-53Q-20-44-10-52-2-42 8-51 18-43 28-53L36-40H20Q10-34 0-40-10-34-20-40Z"
      />
      {TREE_LIGHTS.map(([lightX, lightY], index) => (
        <circle
          key={index}
          cx={lightX}
          cy={lightY}
          r="2.6"
          fill={LIGHT_COLOURS[index % LIGHT_COLOURS.length]}
          className="ny-twinkle"
          style={{ animationDelay: `${-index * 0.37}s` }}
        />
      ))}
    </g>
  );
}

// Small village house with glowing windows, a snowy roof and chimney smoke.
function House({ x, y, scale }: { x: number; y: number; scale: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <ellipse cx="0" cy="4" rx="54" ry="12" fill="#ffcf70" opacity="0.28" />
      <path fill="#12383b" d="M-30-34H30V4H-30ZM12-66H22V-44H12Z" />
      <path fill="#f3faf8" d="M0-68 42-32Q34-26 27-32 18-24 9-32 0-24-9-32-18-24-27-32-34-26-42-32Z" />
      <path fill="#ffd27a" d="M-20-22H-6V-8H-20ZM6-22H20V-8H6Z" className="ny-window" />
      <path fill="none" stroke="#12383b" strokeWidth="1.6" d="M-13-22V-8M-20-15H-6M13-22V-8M6-15H20" />
      <path fill="none" stroke="#d6ebe7" strokeWidth="5" strokeLinecap="round" opacity="0.35" d="M17-72C10-84 25-92 17-104 11-114 22-120 18-130" className="ny-smoke" />
    </g>
  );
}

// Night landscape for the opening: aurora, stars, moon, a lit village and snowy fir trees.
// Layers drift by different amounts, which gives the scene depth.
export function OpeningBackdrop() {
  const layer = (shift: string): LayerStyle => ({ "--shift": shift });

  return (
    <div className="ny-backdrop">
      <svg className="ny-layer" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
        {STARS.map((star, index) => (
          <circle
            key={index}
            cx={star.x}
            cy={star.y}
            r={star.radius}
            fill="#fff"
            className="ny-twinkle"
            style={{ animationDelay: `${star.delay}s` }}
          />
        ))}
      </svg>
      <div className="ny-aurora ny-aurora-mint" />
      <div className="ny-aurora ny-aurora-rose" />
      <div className="ny-aurora ny-aurora-gold" />
      <div className="ny-moon">
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="50" fill="#fdf3d6" />
          <g fill="#ecdcb0" opacity="0.7">
            <circle cx="34" cy="36" r="10" />
            <circle cx="62" cy="60" r="14" />
            <circle cx="66" cy="28" r="6" />
            <circle cx="33" cy="70" r="6" />
          </g>
        </svg>
      </div>
      <span className="ny-shooting-star" />

      <svg className="ny-layer ny-drift" style={layer("0.6%")} viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
        <path fill="#17545a" d="M-80 640 120 470 210 540 380 410 520 540 640 480 800 590 960 460 1080 540 1240 400 1420 550 1520 490 1680 620V900H-80Z" />
        <path fill="#8fc4c3" opacity="0.75" d="M380 410 438 464 408 458 384 478 356 452 330 450ZM1240 400 1300 452 1268 448 1244 470 1216 444 1186 441ZM120 470 158 507 136 502 116 518 98 500 80 503ZM960 460 1002 481 976 484 956 500 936 480Z" />
      </svg>
      <svg className="ny-layer ny-drift" style={layer("1.2%")} viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
        <path fill="#3d8a87" d="M-80 660C160 590 380 680 620 660 860 640 1040 670 1240 640 1420 620 1560 650 1680 640V900H-80Z" />
        {HOUSES.map((house) => (
          <House key={house.x} {...house} />
        ))}
      </svg>
      <svg className="ny-layer ny-drift" style={layer("2%")} viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
        <path fill="#bcdedb" d="M-80 712C200 676 460 730 800 706 1120 684 1400 722 1680 696V900H-80Z" />
        {TREES.map((tree) => (
          <LitTree key={tree.x} {...tree} />
        ))}
      </svg>
      <svg className="ny-layer" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="ny-snow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f6fcfb" />
            <stop offset="1" stopColor="#dcefec" />
          </linearGradient>
        </defs>
        <path fill="url(#ny-snow)" d="M-20 728C340 700 620 734 900 722 1200 710 1400 732 1620 716V900H-20Z" />
        <path fill="none" stroke="#c3dfdb" strokeWidth="3" strokeLinecap="round" opacity="0.8" d="M80 800q90-12 190 2M1240 790q110-14 220 2M1010 862q90-8 170 2M210 866q80-10 150 0" />
      </svg>
    </div>
  );
}
