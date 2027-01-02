export type Level = 'gap' | 'weak' | 'good' | 'none';

export interface Cell {
  crop: string;
  state: string;
  domain: string;
  gaps: number;
  answers: number;
  level: Level;
}

export interface Report {
  as_of: string;
  days: number;
  source: string;
  read: number;
  covered: number;
  real_gaps: number;
  groups: number;
  crops: string[];
  heatmap: {states: string[]; domains: string[]; no_state: number; cells: Cell[]};
  outreach: {
    state: string;
    farmers: number;
    questions: number;
    focus: {crop: string; domain: string; farmers: number}[];
  }[];
}

export interface Gap {
  rank: number;
  crop: string;
  domain: string;
  example: string;
  farmers: number;
  last_week: number;
  this_week: number;
  trend: string;
  score: number;
  states: Record<string, number>;
}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, {signal});
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail ?? 'The report server is not responding.');
  }
  return response.json();
}

export const getReport = (signal: AbortSignal) => get<Report>('/api/report', signal);

export function getGaps(crop: string, state: string, signal: AbortSignal) {
  const query = new URLSearchParams();
  if (crop) query.set('crop', crop);
  if (state) query.set('state', state);
  return get<{total: number; gaps: Gap[]}>(`/api/gaps?${query}`, signal);
}
