import type { IGdbPushesByDay } from "@/hooks/services/gdbCleaningService";
import { dayString, type IDayRange } from "../dateRange";

// every day from start to end, as yyyy-mm-dd
const daysBetween = (start: string, end: string) => {
  const days: string[] = [];
  const day = new Date(`${start}T00:00:00`);
  const last = new Date(`${end}T00:00:00`);
  while (day <= last && days.length < 400) {
    days.push(dayString(day));
    day.setDate(day.getDate() + 1);
  }
  return days;
};

const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });

interface Props {
  rows: IGdbPushesByDay[];
  range: IDayRange;
}

// answers pushed to the GDB, one row per person and one column per day
export const GdbPushesTable = ({ rows, range }: Props) => {
  const today = dayString(new Date());
  const firstDay = rows.reduce((min, r) => (r.day < min ? r.day : min), today);
  const days = daysBetween(range.start || firstDay, range.end || today);

  const people = new Map<string, { name: string; byDay: Map<string, number> }>();
  for (const row of rows) {
    const key = row.userId ?? "unknown";
    const person = people.get(key) ?? { name: row.userName ?? "Not recorded", byDay: new Map() };
    person.byDay.set(row.day, (person.byDay.get(row.day) ?? 0) + row.count);
    people.set(key, person);
  }
  const list = [...people.entries()]
    .map(([id, p]) => ({ id, name: p.name, counts: days.map((d) => p.byDay.get(d) ?? 0) }))
    .map((p) => ({ ...p, total: p.counts.reduce((a, b) => a + b, 0) }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total);
  const dayTotals = days.map((_, i) => list.reduce((sum, p) => sum + p.counts[i], 0));
  const total = dayTotals.reduce((a, b) => a + b, 0);

  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className="sticky left-0 bg-muted p-3 text-left">Person</th>
            {days.map((d) => (
              <th key={d} className="whitespace-nowrap p-3 text-right">
                {dayLabel(d)}
              </th>
            ))}
            <th className="border-l p-3 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 && (
            <tr className="border-t">
              <td colSpan={days.length + 2} className="p-6 text-center text-muted-foreground">
                No answers pushed in this period.
              </td>
            </tr>
          )}
          {list.map((p) => (
            <tr key={p.id} className="border-t">
              <td className="sticky left-0 whitespace-nowrap bg-background p-3">{p.name}</td>
              {p.counts.map((n, i) => (
                <td key={days[i]} className={`p-3 text-right ${n ? "" : "text-muted-foreground/50"}`}>
                  {n}
                </td>
              ))}
              <td className="border-l p-3 text-right font-medium">{p.total.toLocaleString("en-IN")}</td>
            </tr>
          ))}
          <tr className="border-t bg-muted/50 font-medium">
            <td className="sticky left-0 bg-muted p-3">All</td>
            {dayTotals.map((n, i) => (
              <td key={days[i]} className="p-3 text-right">
                {n}
              </td>
            ))}
            <td className="border-l p-3 text-right">{total.toLocaleString("en-IN")}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};
