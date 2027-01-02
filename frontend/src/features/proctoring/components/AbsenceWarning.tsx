import { TriangleAlert } from "lucide-react";
import { useProctoringStore } from "../store";
import type { ProctoringState } from "../types";
import { formatDuration, formatTimeLeft } from "../utils";

const formatTime = (date: string) =>
  new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Warns in two steps while nobody is in view, then says that an incident is being recorded. */
export const AbsenceWarning = ({ state }: { state: ProctoringState }) => {
  const awayMs = useProctoringStore((s) => s.awayMs);
  const { warning, urgent, incident } = state.absenceSeconds;
  const awaySeconds = awayMs / 1000;
  const step =
    awaySeconds >= incident
      ? "incident"
      : awaySeconds >= urgent
        ? "urgent"
        : awaySeconds >= warning
          ? "warning"
          : null;
  const awayFor = formatDuration(Math.floor(awaySeconds));
  const timeLeft = formatTimeLeft(incident * 1000, awayMs).text;

  return (
    <>
      {/* Screen readers hear each step once, not every second of the countdown. */}
      <p role="alert" className="sr-only">
        {step === "warning" && "We can't see you. Please come back in front of your camera."}
        {step === "urgent" && "You are still out of view. An incident will start soon."}
        {step === "incident" && "An incident is being recorded until you are back in view."}
      </p>
      {step && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-4 z-[900] flex justify-center px-4"
        >
          {step === "warning" ? (
            <p className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm tabular-nums text-amber-900 shadow-lg">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              We haven&apos;t seen you for {awayFor}. Please come back in front of your camera.
            </p>
          ) : (
            <div className="flex max-w-lg items-start gap-3 rounded-xl border-2 border-red-500 bg-red-50 px-6 py-4 tabular-nums text-red-800 shadow-2xl">
              <TriangleAlert className="mt-0.5 h-6 w-6 shrink-0" />
              <div>
                <p className="text-lg font-semibold">
                  {step === "urgent"
                    ? `Incident starts in ${timeLeft}`
                    : "Incident being recorded"}
                </p>
                <p className="text-sm">
                  {step === "urgent"
                    ? `You have been out of view for ${awayFor}. Come back in front of your camera to stop this.`
                    : `Out of view for ${awayFor}. ${state.incidentSince ? `Started at ${formatTime(state.incidentSince)}. ` : ""}It ends when you are back in front of your camera.`}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};
