import { useState } from "react";
import { Camera, CameraOff, GripHorizontal } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { useProctoringStore } from "../store";
import type { ProctoringState } from "../types";
import { useDraggable } from "../useDraggable";
import { useProctoringActions } from "../useProctoring";
import { formatDuration } from "../utils";
import { CameraPreview } from "./CameraPreview";
import { CheckOutButton } from "./LockedDialog";
import { StepAwayDialog } from "./StepAwayDialog";

/** Ignores a blink-long miss, such as a quick turn of the head. */
const OUT_OF_VIEW_MS = 1500;

/** Counts up while nobody is in view. Separate so only this redraws every second. */
const AwayTimer = () => {
  const seconds = useProctoringStore((s) => Math.floor(s.awayMs / 1000));
  return (
    <span role="timer" className="font-semibold tabular-nums text-red-600">
      {formatDuration(seconds)}
    </span>
  );
};

/** Live camera box. It is always open and can be dragged anywhere on the screen. */
export const MonitoringPill = ({ state }: { state: ProctoringState }) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const outOfView = useProctoringStore((s) => s.awayMs >= OUT_OF_VIEW_MS);
  const actions = useProctoringActions();
  const { ref, style, handleProps } = useDraggable<HTMLElement>();
  const [steppingAway, setSteppingAway] = useState(false);

  const status =
    camera !== "on"
      ? { color: "text-muted-foreground", border: "", label: "Starting camera..." }
      : outOfView
        ? { color: "text-red-600", border: "border-red-500", label: "Away" }
        : { color: "text-green-600", border: "", label: "You are in view" };
  const Icon = outOfView ? CameraOff : Camera;

  return (
    <section
      ref={ref}
      style={style}
      aria-label="Camera monitoring"
      className={`fixed bottom-4 left-4 z-40 w-52 rounded-xl border-2 bg-card p-2 text-sm text-card-foreground shadow-lg ${status.border}`}
    >
      <div
        {...handleProps}
        title="Drag to move"
        data-testid="monitoring-drag-handle"
        className="cursor-grab touch-none select-none active:cursor-grabbing"
      >
        <div className="flex items-center gap-2 px-1 pb-2">
          <Icon className={`h-5 w-5 shrink-0 ${status.color}`} />
          <span role="status" className={`flex-1 font-medium ${status.color}`}>
            {status.label}
          </span>
          {camera === "on" && outOfView && <AwayTimer />}
          <GripHorizontal className="h-4 w-4 text-muted-foreground" />
        </div>
        <CameraPreview stream={stream} className="aspect-[4/3] w-full" />
      </div>

      <div className="mt-2 flex gap-2">
        <Button
          variant="outline"
          className="h-8 flex-1 px-2 text-xs"
          onClick={() => setSteppingAway(true)}
        >
          Step away
        </Button>
        <CheckOutButton className="h-8 flex-1 px-2 text-xs" />
      </div>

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
