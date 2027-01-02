import { TriangleAlert } from "lucide-react";
import { useProctoringStore } from "../store";

/** A small banner from the first missed check until the person is seen again. */
export const AbsenceWarning = ({ limit }: { limit: number }) => {
  const missed = useProctoringStore((s) => s.missedChecks);
  const reported = missed >= limit;

  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-0 top-4 z-[900] flex justify-center px-4"
    >
      {missed > 0 && (
        <p
          className={`flex items-start gap-2 rounded-lg border px-4 py-2 text-sm shadow-lg ${
            reported
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-amber-300 bg-amber-50 text-amber-900"
          }`}
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          {reported
            ? "We could not see you for several checks, so an incident was reported."
            : `We can't see you. Please stay in front of your camera. Missed checks: ${missed} of ${limit} before it is reported.`}
        </p>
      )}
    </div>
  );
};
