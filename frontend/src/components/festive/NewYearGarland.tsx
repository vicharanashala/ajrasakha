import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";
import { seededRandom } from "./newYearArt";

const BAUBLE_SPACING_PX = 74;
const SWAG_WIDTH_PX = 210;
const SWAG_DEPTH_PX = 11;
const NEEDLE_COLOURS = ["#0f5a3b", "#1b7a4e", "#4fae74"];
const BAUBLE_COLOURS = ["#d92f43", "#ffc95c", "#e9f4ec"];

type BaubleStyle = CSSProperties & { "--i": number };

// Needles along a row of shallow swags, as one path per shade of green.
function needlePaths(width: number, swagWidth: number): string[] {
  const random = seededRandom(8);
  return NEEDLE_COLOURS.map(() => {
    let path = "";
    for (let x = 0; x < width; x += 3.4) {
      const across = (x % swagWidth) / swagWidth;
      const y = 2 + 4 * across * (1 - across) * SWAG_DEPTH_PX;
      const angle = random() * Math.PI * 2;
      const length = 5 + random() * 5;
      path += `M${x.toFixed(1)} ${y.toFixed(1)}l${(Math.cos(angle) * length).toFixed(1)} ${(Math.sin(angle) * length).toFixed(1)}`;
    }
    return path;
  });
}

// Pine garland with baubles, hanging below the nearest positioned parent. It is only
// decoration, so the whole strip lets clicks through.
export function NewYearGarland() {
  const { decorationsEnabled } = useFestiveSeason();
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => window.innerWidth);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(container);
    return () => observer.disconnect();
  }, [decorationsEnabled]);

  if (!decorationsEnabled) return null;

  const swagWidth = width / Math.max(1, Math.round(width / SWAG_WIDTH_PX));
  const baubleCount = Math.max(3, Math.round(width / BAUBLE_SPACING_PX));

  return (
    <div ref={containerRef} aria-hidden="true" className="newyear-garland">
      <svg width={width} height="30" className="absolute inset-0 overflow-visible">
        {needlePaths(width, swagWidth).map((path, index) => (
          <path key={index} d={path} stroke={NEEDLE_COLOURS[index]} strokeWidth="2.2" strokeLinecap="round" />
        ))}
      </svg>
      {Array.from({ length: baubleCount }, (_, index) => {
        const style: BaubleStyle = { "--i": index };
        const colour = BAUBLE_COLOURS[index % BAUBLE_COLOURS.length];
        return (
          <span key={index} className="flex flex-1 justify-center">
            <svg width="18" height="32" viewBox="0 0 22 38" className="newyear-bauble" style={style}>
              <path d="M11 0v14" stroke="#ffe2a0" strokeWidth="1.5" />
              <path d="M8 12h6v4H8z" fill="#ffe2a0" />
              <circle cx="11" cy="25" r="10" fill={colour} />
              <path d="M1.5 27a10 10 0 0 0 19 0c-6 3-13 3-19 0z" fill="#000" opacity="0.18" />
              <circle cx="7.5" cy="21" r="2.5" fill="#fff" opacity="0.7" />
            </svg>
          </span>
        );
      })}
    </div>
  );
}
