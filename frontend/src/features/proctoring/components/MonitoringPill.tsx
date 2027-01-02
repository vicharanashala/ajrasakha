import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { toast } from "@/shared/components/toast";
import { useProctoringStore } from "../store";
import type { ProctoringState } from "../types";
import { useProctoringActions } from "../useProctoring";
import { CameraPreview } from "./CameraPreview";
import { StepAwayDialog } from "./StepAwayDialog";

/** Always-visible monitoring status with a collapsible preview and the Step away button. */
export const MonitoringPill = ({
  state,
  onCheckNow,
}: {
  state: ProctoringState;
  /** Runs a camera check now; resolves to whether the person was seen. */
  onCheckNow: () => Promise<boolean>;
}) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const promptPresence = useProctoringStore((s) => s.promptPresence);
  const actions = useProctoringActions();
  const [expanded, setExpanded] = useState(false);
  const [steppingAway, setSteppingAway] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (promptPresence) setExpanded(true);
  }, [promptPresence]);

  const checkNow = async () => {
    setBusy(true);
    try {
      if (!(await onCheckNow())) toast.warning("We still can't see you. Please adjust your camera.");
    } finally {
      setBusy(false);
    }
  };

  const status =
    camera !== "on"
      ? { dot: "bg-gray-400", label: "Starting camera..." }
      : promptPresence
        ? { dot: "bg-amber-500", label: "Can't see you" }
        : { dot: "bg-green-500", label: "Camera on" };

  return (
    <section
      aria-label="Camera monitoring"
      className="fixed bottom-4 left-4 z-40 w-56 rounded-xl border bg-card p-2 text-sm text-card-foreground shadow-lg"
    >
      {/* Announced by screen readers; separate because a button hides roles inside it. */}
      <span role="status" className="sr-only">
        {status.label}
      </span>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full cursor-pointer items-center gap-2 px-1"
      >
        <span className={`h-2.5 w-2.5 rounded-full ${status.dot}`} />
        <span className="flex-1 text-left font-medium">{status.label}</span>
        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
      </button>

      {expanded && (
        <div className="mt-2 space-y-2">
          {stream && <CameraPreview stream={stream} className="aspect-[4/3] w-full" />}
          {promptPresence && (
            <>
              <p>Are you there? We can&apos;t see you in recent checks.</p>
              <Button size="sm" className="w-full" disabled={busy} onClick={checkNow}>
                I&apos;m here
              </Button>
            </>
          )}
        </div>
      )}

      <Button
        size="sm"
        variant="outline"
        className="mt-2 w-full"
        onClick={() => setSteppingAway(true)}
      >
        Step away
      </Button>

      {steppingAway && (
        <StepAwayDialog
          state={state}
          onStart={actions.startBreak}
          onClose={() => setSteppingAway(false)}
        />
      )}
    </section>
  );
};
