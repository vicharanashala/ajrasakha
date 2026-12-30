import { cn } from "@/lib/utils";

interface FigureProps {
  className?: string;
  /** Walks on the spot. Disabled for reduced motion via CSS. */
  animated?: boolean;
}

// Santa's head in profile, shared by the full figure and the small icon.
function SantaHead() {
  return (
    <>
      <path fill="#fff" d="M-14-176C-20-150-10-122 16-114 38-120 46-140 38-160L30-172Z" />
      <circle cx="14" cy="-170" r="20" fill="#f0b99a" />
      <path fill="#fff" d="M-10-164C-4-156 4-158 10-160 18-154 28-154 36-160 42-146 34-126 16-120-4-126-14-144-10-164Z" />
      <path fill="#e6eeec" d="M12-161C18-166 30-166 38-158 30-152 18-152 12-161Z" />
      <circle cx="33" cy="-168" r="5.5" fill="#dd8468" />
      <circle cx="22" cy="-174" r="2.6" fill="#12302f" />
      <path fill="none" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" d="M17-181Q22-184 27-181" />
      <path fill="#c8243a" d="M-10-184C-8-206 14-216 30-204 34-198 34-190 33-184Z" />
      <path fill="#a3182b" d="M14-209C-4-216-20-206-22-190-14-198-4-198 2-196Z" />
      <circle cx="-21" cy="-187" r="8" fill="#fff" />
      <rect x="-14" y="-190" width="51" height="12" rx="6" fill="#fff" />
    </>
  );
}

function SantaLeg({ colour, back = false }: { colour: string; back?: boolean }) {
  return (
    <g transform={`translate(${back ? -6 : 12} 0)`}>
      <g className={cn("ny-leg", back && "ny-leg-back")}>
        <path fill={colour} d="M-12-66H12V-20H-10Z" />
        <rect x="-13" y="-25" width="25" height="8" rx="4" fill="#fff" />
        <path fill="#12302f" d="M-10-17H10V-10C20-10 25-6 25 0H-10Z" />
      </g>
    </g>
  );
}

const SACK_DIGITS = [
  { digit: "2", x: -126, y: -152, turn: "rotate(-13 -112 -152)" },
  { digit: "0", x: -96, y: -156, turn: "rotate(5 -84 -156)" },
  { digit: "2", x: -70, y: -155, turn: "rotate(-5 -60 -155)" },
  { digit: "6", x: -46, y: -152, turn: "rotate(13 -34 -152)" },
];

interface SantaFigureProps extends FigureProps {
  /** Shows a small 2027 peeking out of the sack's pocket. */
  showsNextYear?: boolean;
}

// Santa facing right with 2026 in the sack on his back.
export function SantaFigure({ className, animated = true, showsNextYear = false }: SantaFigureProps) {
  return (
    <svg
      viewBox="-150 -228 250 232"
      aria-hidden="true"
      focusable="false"
      className={cn("block overflow-visible", animated && "ny-walking", className)}
    >
      <SantaLeg colour="#8f1224" back />
      <SantaLeg colour="#c8243a" />
      <g className="ny-bob">
        <g fontFamily="Modak, sans-serif" fontSize="58" fill="#a9c7cc" stroke="#3d666d" strokeWidth="1.6">
          {SACK_DIGITS.map(({ digit, x, y, turn }) => (
            <text key={x} data-sack-digit x={x} y={y} transform={turn}>
              {digit}
            </text>
          ))}
        </g>
        <path fill="#c98f3c" d="M-122-160C-150-126-146-62-108-50-82-42-46-42-28-54-4-74-8-130-22-160Z" />
        <path fill="#a87127" d="M-122-160C-150-126-146-62-108-50-96-46-84-45-72-45-118-60-120-120-100-160Z" />
        {showsNextYear && (
          <text
            x="-86"
            y="-97"
            textAnchor="middle"
            fontFamily="Modak, sans-serif"
            fontSize="30"
            fill="#d2293f"
            stroke="#fff"
            strokeWidth="3"
            paintOrder="stroke"
            className="ny-peek"
          >
            2027
          </text>
        )}
        <path fill="#0f5a4c" d="M-121-103h70v30q-35 12-70 0z" />
        <path fill="none" stroke="#f7e3b4" strokeWidth="2.2" strokeDasharray="5 4" d="M-117-99h62v23q-31 10-62 0z" />
        <path fill="none" stroke="#8a5a1b" strokeWidth="9" strokeLinecap="round" d="M-122-159Q-72-146-21-159" />
        <path fill="none" stroke="#f2d492" strokeWidth="3" strokeDasharray="6 5" d="M-122-159Q-72-146-21-159" />

        <path fill="#c8243a" d="M-28-54C-42-96-26-138 2-142 34-140 50-102 42-54Z" />
        <path fill="#fff" d="M18-132h9l4 78h-10z" />
        <path fill="#12302f" d="M-35-92Q6-78 45-92V-79Q6-66-36-79Z" />
        <rect x="14" y="-89" width="19" height="16" rx="3" fill="none" stroke="#f2c14e" strokeWidth="4" />
        <rect x="-36" y="-63" width="84" height="15" rx="7.5" fill="#fff" />
        <path fill="none" stroke="#8a5a1b" strokeWidth="6" d="M-30-157Q0-150 32-108" />
        <SantaHead />
        <path fill="none" stroke="#a3182b" strokeWidth="22" strokeLinecap="round" d="M-6-124Q-4-98 22-104" />
        <rect x="17" y="-117" width="10" height="25" rx="5" fill="#fff" transform="rotate(-8 22 -104)" />
        <circle cx="35" cy="-107" r="10" fill="#0f5a4c" />
      </g>
    </svg>
  );
}

// Just Santa's head, for buttons and menus.
export function SantaIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="-34 -217 76 106" aria-hidden="true" focusable="false" className={cn("shrink-0", className)}>
      <SantaHead />
    </svg>
  );
}
