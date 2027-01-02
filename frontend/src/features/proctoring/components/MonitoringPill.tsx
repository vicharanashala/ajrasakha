import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { toast } from "@/shared/components/toast";
import { openCamera } from "../camera";
import { useProctoringStore } from "../store";
import type { ProctoringState } from "../types";
import { useProctoringActions } from "../useProctoring";
import { formatTimeLeft } from "../utils";
import { CameraPreview } from "./CameraPreview";
import { StepAwayDialog } from "./StepAwayDialog";

const EXTEND_MINUTES = 5;

/** Always-visible monitoring status with a collapsible preview and the Step away button. */
export const MonitoringPill = ({
  state,
  onCheckNow,
}: {
  state: ProctoringState;
  /** Runs a camera check now; resolves to whether the expert was seen. */
  onCheckNow: () => Promise<boolean>;
}) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const promptPresence = useProctoringStore((s) => s.promptPresence);
  const actions = useProctoringActions();
  const [expanded, setExpanded] = useState(false);
  const [steppingAway, setSteppingAway] = useState(false);
  const [busy, setBusy] = useState(false);

  const { session, activeBreak } = state;
  const cameraLost = session?.camera === "on" && camera === "lost";
  const needsAttention = !activeBreak && (promptPresence || cameraLost);

  useEffect(() => {
    if (needsAttention) setExpanded(true);
  }, [needsAttention]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const checkNow = () =>
    run(async () => {
      if (!(await onCheckNow())) toast.warning("We still can't see you. Please adjust your camera.");
    });
  const retryCamera = () =>
    run(async () => {
      const error = await openCamera();
      if (error) toast.error(error);
    });

  const status = !session
    ? { dot: "bg-amber-500", label: "Camera not set up" }
    : session.camera === "unavailable"
      ? { dot: "bg-gray-400", label: "No camera" }
      : cameraLost
        ? { dot: "bg-red-500", label: "Camera off" }
        : camera !== "on"
          ? { dot: "bg-gray-400", label: "Starting camera..." }
          : promptPresence
            ? { dot: "bg-amber-500", label: "Can't see you" }
            : { dot: "bg-green-500", label: "Camera on" };

  return (
    <section
      aria-label="Camera monitoring"
      className="fixed bottom-4 left-4 z-40 w-56 rounded-xl border bg-card p-2 text-sm text-card-foreground shadow-lg"
    >
      {activeBreak ? (
        <AwayPanel
          state={state}
          busy={busy}
          onBack={() => run(actions.endBreak)}
          onExtend={() => run(() => actions.extendBreak(EXTEND_MINUTES))}
        />
      ) : (
        <>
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
              {promptPresence && camera === "on" && (
                <>
                  <p>Are you there? We can&apos;t see you in recent checks.</p>
                  <Button size="sm" className="w-full" disabled={busy} onClick={checkNow}>
                    I&apos;m here
                  </Button>
                </>
              )}
              {cameraLost && (
                <Button size="sm" className="w-full" disabled={busy} onClick={retryCamera}>
                  Turn camera on
                </Button>
              )}
              {session?.camera !== "on" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => void actions.setUpCamera()}
                >
                  Set up camera
                </Button>
              )}
            </div>
          )}

          {session && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2 w-full"
              onClick={() => setSteppingAway(true)}
            >
              Step away
            </Button>
          )}
        </>
      )}

      {steppingAway && !activeBreak && (
        <StepAwayDialog
          state={state}
          onStart={actions.startBreak}
          onClose={() => setSteppingAway(false)}
        />
      )}
    </section>
  );
};

const AwayPanel = ({
  state,
  busy,
  onBack,
  onExtend,
}: {
  state: ProctoringState;
  busy: boolean;
  onBack: () => void;
  onExtend: () => void;
}) => {
  const [now, setNow] = useState(() => Date.now());
  const notified = useRef(false);
  const endsAt = new Date(state.activeBreak!.plannedEndAt).getTime();
  const { text, over } = formatTimeLeft(endsAt, now + state.clockOffsetMs);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (over && !notified.current) {
      toast.warning("Your break time is over. Press \"I'm back\" or extend your break.");
    }
    notified.current = over;
  }, [over]);

  return (
    <div className="space-y-2">
      <p role="timer" className={`px-1 font-medium ${over ? "text-red-600" : ""}`}>
        {over ? `Break over by ${text}` : `Away, ${text} left`}
      </p>
      <p className="px-1 text-xs text-muted-foreground">Your camera is off.</p>
      <div className="flex gap-2">
        <Button size="sm" className="flex-1" disabled={busy} onClick={onBack}>
          I&apos;m back
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onExtend}>
          +{EXTEND_MINUTES} min
        </Button>
      </div>
    </div>
  );
};
