import {useEffect, useState} from 'react';
import {getGaps, getReport, type Gap, type Report} from './api';
import {Heatmap} from './Heatmap';

export function App() {
  const [report, setReport] = useState<Report | null>(null);
  const [found, setFound] = useState<{total: number; gaps: Gap[]} | null>(null);
  const [crop, setCrop] = useState('');
  const [state, setState] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    getReport(request.signal)
      .then(setReport)
      .catch(e => !request.signal.aborted && setError(e.message));
    return () => request.abort();
  }, []);

  useEffect(() => {
    // Cancelling the old request stops a slow answer replacing a newer one.
    const request = new AbortController();
    getGaps(crop, state, request.signal)
      .then(setFound)
      .catch(e => !request.signal.aborted && setError(e.message));
    return () => request.abort();
  }, [crop, state]);

  if (error) return <main><h1>GDB Gap Dashboard</h1><p role="alert">{error}</p></main>;
  if (!report || !found) return <main><p>Loading the report…</p></main>;

  const date = new Date(report.as_of).toLocaleDateString('en-IN', {dateStyle: 'long', timeZone: 'UTC'});
  const stats: [string, number][] = [
    ['Questions read', report.read],
    ['Already covered', report.covered],
    ['Real gaps', report.real_gaps],
    ['Groups', report.groups],
  ];

  return (
    <main>
      <h1>GDB Gap Dashboard</h1>
      <p className="soft">{report.days} days up to {date}. Source: {report.source}</p>

      <div className="stats">
        {stats.map(([name, value]) => <div key={name}><b>{value}</b>{name}</div>)}
      </div>

      <div className="filters">
        <label>Crop
          <select value={crop} onChange={e => setCrop(e.target.value)}>
            <option value="">All crops</option>
            {report.crops.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label>State
          <select value={state} onChange={e => setState(e.target.value)}>
            <option value="">All states</option>
            {report.heatmap.states.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
      </div>

      <h2>Coverage heatmap</h2>
      <p>Unanswered questions compared with GDB answers. Select a state to filter the gaps below.</p>
      <Heatmap heatmap={report.heatmap} crop={crop} state={state} onPickState={setState} />

      <h2>Most needed answers</h2>
      <p className="soft">Showing {found.gaps.length} of {found.total} groups</p>
      {found.gaps.length === 0 && <p>No gaps for this crop and state.</p>}
      {found.gaps.map(gap => (
        <article key={gap.rank}>
          <h3>{gap.rank}. {gap.crop}: {gap.domain}</h3>
          <p>{gap.example}</p>
          <p className="soft">
            {gap.farmers} farmers · {gap.trend} ({gap.last_week} last week, {gap.this_week} this week) · score {gap.score}
            <br />
            {Object.entries(gap.states).map(([name, count]) => `${name} (${count})`).join(', ')}
          </p>
        </article>
      ))}

      <h2>Where outreach should go first</h2>
      {report.outreach.map((row, index) => (
        <article key={row.state}>
          <h3>{index + 1}. {row.state}</h3>
          <p>{row.farmers} farmers, {row.questions} unanswered questions</p>
          <p className="soft">
            Focus: {row.focus.map(f => `${f.crop}, ${f.domain} (${f.farmers})`).join('; ')}
          </p>
        </article>
      ))}
    </main>
  );
}
