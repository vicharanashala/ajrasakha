import { cn } from "@/lib/utils";

interface NewYearTreeIconProps {
  className?: string;
  /** Lets the star and lights twinkle. */
  animated?: boolean;
}

// Small Christmas tree used in the greeting chip, the theme menu and the greeting card.
export function NewYearTreeIcon({ className, animated = false }: NewYearTreeIconProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={cn("shrink-0 overflow-visible", animated && "newyear-tree-animated", className)}
    >
      <path d="M28 52h8v10h-8z" fill="#7a4a2b" />
      <path d="M32 4 50 26H14z" fill="#3f9a66" />
      <path d="M32 16 55 40H9z" fill="#2b8152" />
      <path d="M32 30 60 55H4z" fill="#1f6b43" />
      <g className="newyear-tree-light" fill="#ff5a6c">
        <circle cx="26" cy="22" r="3" />
        <circle cx="42" cy="46" r="3.5" />
      </g>
      <g className="newyear-tree-light newyear-tree-light-late" fill="#ffe2a0">
        <circle cx="39" cy="33" r="3" />
        <circle cx="20" cy="46" r="3.5" />
      </g>
      <path d="m32-1 2.4 5.6 6 .6-4.5 4 1.3 6L32 12l-5.2 3.2 1.3-6-4.5-4 6-.6z" fill="#ffc95c" />
    </svg>
  );
}
