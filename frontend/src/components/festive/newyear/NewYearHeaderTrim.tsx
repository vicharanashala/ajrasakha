import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useFestiveSeason } from "@/hooks/ui/useFestiveSeason";

const BULB_SPACING_PX = 58;
const BULB_TONES = ["berry", "gold", "pine"] as const;

type BulbStyle = CSSProperties & { "--i": number };

// Settled snow along the bottom edge of the header with coloured bulbs below it.
export function NewYearHeaderTrim() {
  const { decorationsEnabled } = useFestiveSeason();
  const trimRef = useRef<HTMLDivElement>(null);
  const [bulbCount, setBulbCount] = useState(0);

  useEffect(() => {
    const trim = trimRef.current;
    if (!trim) return;
    const observer = new ResizeObserver(([entry]) =>
      setBulbCount(Math.max(5, Math.round(entry.contentRect.width / BULB_SPACING_PX))),
    );
    observer.observe(trim);
    return () => observer.disconnect();
  }, [decorationsEnabled]);

  if (!decorationsEnabled) return null;

  return (
    <div ref={trimRef} aria-hidden="true" className="ny-trim">
      <svg viewBox="0 0 1200 15" preserveAspectRatio="none">
        <path d="M0 0H1200V5C1160 14 1120 13 1080 6 1030 1 1000 13 940 13 880 13 860 4 800 5 740 6 720 15 650 14 590 13 570 4 510 5 450 6 430 14 360 13 300 12 280 3 220 5 160 7 140 15 80 13 40 12 20 7 0 6Z" />
      </svg>
      <div className="ny-bulbs">
        {Array.from({ length: bulbCount }, (_, index) => {
          const style: BulbStyle = { "--i": index };
          return (
            <span
              key={index}
              className="ny-bulb"
              data-tone={BULB_TONES[index % BULB_TONES.length]}
              style={style}
            />
          );
        })}
      </div>
    </div>
  );
}
