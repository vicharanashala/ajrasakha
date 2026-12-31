import { NewYearTreeIcon } from "./NewYearTreeIcon";

const STARS = [[24, 18], [62, 34], [104, 14], [212, 20], [250, 38], [290, 16]];
const PINES = [[18, 34], [52, 26], [84, 38], [118, 24], [204, 26], [238, 38], [272, 28], [304, 36]];

// Winter evening over a snowy field of young wheat, used at the top of the greeting card.
export function NewYearScene({ animated }: { animated: boolean }) {
  return (
    <>
      <svg viewBox="0 0 320 112" preserveAspectRatio="xMidYMax slice" aria-hidden="true" className="absolute inset-0 h-full w-full">
        <path d="M0 0H320V112H0Z" fill="#0f4433" />
        <circle cx="272" cy="26" r="11" fill="#ffe9bd" />
        {STARS.map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="1.1" fill="#ffe2a0" />
        ))}
        <path d="M0 78C70 62 130 76 190 68 250 60 290 70 320 64V112H0Z" fill="#1d6048" />
        {PINES.map(([x, height]) => (
          <g key={x} transform={`translate(${x} 92)`}>
            <path d={`M0 ${-height}L${height * 0.3} 0H${-height * 0.3}Z`} fill="#0b4430" />
            <path d={`M0 ${-height}L${height * 0.1} ${-height * 0.66}L0 ${-height * 0.74}L${-height * 0.1} ${-height * 0.66}Z`} fill="#fff" />
          </g>
        ))}
        <path d="M0 92C70 84 140 94 200 88 250 84 290 92 320 88V112H0Z" fill="#cfe3d7" />
        <path d="M0 98C80 90 150 100 210 95 260 91 290 98 320 95V112H0Z" fill="#f7fbf8" />
        <g stroke="#4f9f4a" strokeWidth="1.4" strokeLinecap="round" fill="none">
          {[36, 92, 226, 284].map((x) => (
            <path key={x} d={`M${x} 108q-1-5-4-7m4 7q0-6 0-10m0 10q1-5 4-7`} />
          ))}
        </g>
      </svg>
      <NewYearTreeIcon className="absolute bottom-1.5 left-1/2 h-20 w-20 -translate-x-1/2" animated={animated} />
    </>
  );
}
