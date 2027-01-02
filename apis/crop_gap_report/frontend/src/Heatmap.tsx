import type {Level, Report} from './api';

const LEVEL_NAMES: Record<Level, string> = {
  gap: 'No answers',
  weak: 'Too few answers',
  good: 'Enough answers',
  none: 'No data',
};

// Same rule as level() in coverage.py, needed here to add several crops together.
function levelOf(gaps: number, answers: number): Level {
  if (gaps === 0) return answers ? 'good' : 'none';
  if (answers === 0) return 'gap';
  return answers >= gaps ? 'good' : 'weak';
}

interface Props {
  heatmap: Report['heatmap'];
  crop: string;
  state: string;
  onPickState: (state: string) => void;
}

export function Heatmap({heatmap, crop, state, onPickState}: Props) {
  const totals = new Map<string, {gaps: number; answers: number}>();
  for (const cell of heatmap.cells) {
    if (crop && cell.crop !== crop) continue;
    const key = `${cell.state}|${cell.domain}`;
    const total = totals.get(key) ?? {gaps: 0, answers: 0};
    totals.set(key, {gaps: total.gaps + cell.gaps, answers: total.answers + cell.answers});
  }

  return (
    <>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">State</th>
              {heatmap.domains.map(domain => (
                <th scope="col" key={domain}>{domain}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {heatmap.states.map(name => (
              <tr key={name}>
                <th scope="row">
                  <button aria-pressed={state === name} onClick={() => onPickState(state === name ? '' : name)}>
                    {name}
                  </button>
                </th>
                {heatmap.domains.map(domain => {
                  const {gaps, answers} = totals.get(`${name}|${domain}`) ?? {gaps: 0, answers: 0};
                  const level = levelOf(gaps, answers);
                  return (
                    <td key={domain} className={level} title={LEVEL_NAMES[level]}>
                      {level === 'none' ? '–' : <>Asked: {gaps}<br />Answers: {answers}</>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="key">
        {(Object.keys(LEVEL_NAMES) as Level[]).map(level => (
          <span key={level} className={level}>{LEVEL_NAMES[level]}</span>
        ))}
      </div>
      {heatmap.no_state > 0 && (
        <p className="soft">Questions with no state, not on this map: {heatmap.no_state}</p>
      )}
    </>
  );
}
