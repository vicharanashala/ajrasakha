import { useState } from "react";
import { Button } from "@/components/atoms/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/atoms/select";
import { useGdbHistory, useGdbHistoryPeople, useGdbPushesByDay } from "@/hooks/api/gdbCleaning/useGdbCleaning";
import { ACTION_LABELS, type GdbAction } from "../types";
import { PRESETS, toQueryRange, type IDayRange } from "../dateRange";
import { GdbDateRange } from "./GdbDateRange";
import { GdbPushesTable } from "./GdbPushesTable";

// the Select needs a value for "no filter"
const ANY = "any";

const LIMIT = 20;

// what the reviewer added to the action, in a few words
const detailText = (details: Record<string, unknown> | null) => {
  if (!details) return "";
  const parts: string[] = [];
  if (details.parameter) parts.push(`${String(details.parameter).replace(/_/g, " ")} set to ${String(details.result)}`);
  if (typeof details.count === "number") parts.push(`${details.count} source(s)`);
  if (details.comment) parts.push(String(details.comment));
  return parts.join(" - ");
};

export const GdbHistoryView = ({ onOpen }: { onOpen: (id: string) => void }) => {
  const [range, setRange] = useState<IDayRange>(PRESETS[1].range());
  const [scope, setScope] = useState<"mine" | "all">("all");
  const [person, setPerson] = useState<string>(ANY);
  const [action, setAction] = useState<string>(ANY);
  const [page, setPage] = useState(1);
  const userId = person === ANY ? undefined : person;
  const { data, isLoading, isError } = useGdbHistory({
    ...toQueryRange(range),
    scope,
    userId,
    action: action === ANY ? undefined : (action as GdbAction),
    page,
    limit: LIMIT,
  });
  const people = useGdbHistoryPeople();
  const pushes = useGdbPushesByDay({ ...toQueryRange(range), scope, userId });
  const showWho = scope === "all" || Boolean(userId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <GdbDateRange
          value={range}
          onChange={(next) => {
            setRange(next);
            setPage(1);
          }}
        />
        <div className="flex gap-2 text-sm">
          {(["mine", "all"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setScope(value);
                setPerson(ANY);
                setPage(1);
              }}
              className={`rounded-md border px-3 py-1 ${
                scope === value && !userId ? "bg-primary text-primary-foreground" : "bg-background text-foreground"
              }`}
            >
              {value === "mine" ? "My actions" : "Everyone"}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted-foreground">Person</span>
        <Select
          value={person}
          onValueChange={(v) => {
            setPerson(v);
            if (v !== ANY) setScope("all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-[220px]" aria-label="Person">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All people</SelectItem>
            {(people.data ?? []).map((p) => (
              <SelectItem key={p.userId} value={p.userId}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground">Action</span>
        <Select
          value={action}
          onValueChange={(v) => {
            setAction(v);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-[220px]" aria-label="Action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All actions</SelectItem>
            {(Object.keys(ACTION_LABELS) as GdbAction[]).map((a) => (
              <SelectItem key={a} value={a}>
                {ACTION_LABELS[a]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <h2 className="pt-2 text-base font-semibold">Pushed to GDB per person per day</h2>
      {pushes.isError && <p className="text-sm text-destructive">Could not load the pushes.</p>}
      {pushes.isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {pushes.data && <GdbPushesTable rows={pushes.data} range={range} />}

      <h2 className="pt-2 text-base font-semibold">Activity log</h2>
      {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {isError && <p className="text-sm text-destructive">Could not load the history.</p>}

      {data && data.entries.length === 0 && (
        <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">Nothing in this period.</p>
      )}

      {data && data.entries.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="p-3">When</th>
                {showWho && <th className="p-3">Who</th>}
                <th className="p-3">Action</th>
                <th className="p-3">Question</th>
                <th className="p-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((entry, i) => (
                <tr key={`${entry.answerId}-${entry.at}-${i}`} className="border-t align-top">
                  <td className="whitespace-nowrap p-3">{new Date(entry.at).toLocaleString("en-IN")}</td>
                  {showWho && <td className="p-3">{entry.userName ?? "-"}</td>}
                  <td className="whitespace-nowrap p-3">{ACTION_LABELS[entry.action] ?? entry.action}</td>
                  <td className="p-3">
                    <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => onOpen(entry.answerId)}>
                      {entry.question}
                    </button>
                  </td>
                  <td className="p-3 text-muted-foreground">{detailText(entry.details)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span>
            Page {data.page} of {data.totalPages}
          </span>
          <Button variant="outline" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
};
