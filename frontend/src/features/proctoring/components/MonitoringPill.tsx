import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { useProctoringStore } from "../store";
import type { ProctoringState } from "../types";
import { useDraggable } from "../useDraggable";
import { useProctoringActions } from "../useProctoring";
import { CameraPreview } from "./CameraPreview";
import { StepAwayDialog } from "./StepAwayDialog";

/** Always-visible monitoring status that can be dragged, with a preview and the Step away button. */
export const MonitoringPill = ({ state }: { state: ProctoringState }) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const missed = useProctoringStore((s) => s.missedChecks > 0);
  const actions = useProctoringActions();
  const { ref, style, handleProps } = useDraggable<HTMLElement>();
  const [expanded, setExpanded] = useState(false);
  const [steppingAway, setSteppingAway] = useState(false);

  // Shows the picture so the person can see how to get back into view.
  useEffect(() => {
    if (missed) setExpanded(true);
  }, [missed]);

  const status =
    camera !== "on"
      ? { dot: "bg-gray-400", label: "Starting camera..." }
      : missed
        ? { dot: "bg-amber-500", label: "Can't see you" }
        : { dot: "bg-green-500", label: "Camera on" };

  return (
    <section
      ref={ref}
      style={style}
      aria-label="Camera monitoring"
      className="fixed bottom-4 left-4 z-40 w-56 rounded-xl border bg-card p-2 text-sm text-card-foreground shadow-lg"
    >
      {/* Announced by screen readers; separate because a button hides roles inside it. */}
      <span role="status" className="sr-only">
        {status.label}
      </span>
      <div className="flex items-center gap-1">
        <span
          {...handleProps}
          title="Drag to move"
          data-testid="monitoring-drag-handle"
          className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
        >
          <GripVertical className="h-5 w-5" />
        </span>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="flex flex-1 cursor-pointer items-center gap-2"
        >
          <span className={`h-2.5 w-2.5 rounded-full ${status.dot}`} />
          <span className="flex-1 text-left font-medium">{status.label}</span>
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>
      </div>

      {expanded && stream && (
        <CameraPreview stream={stream} className="mt-2 aspect-[4/3] w-full" />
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
