import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/atoms/button";
import { toast } from "@/shared/components/toast";
import type { ProctoringState } from "../types";
import { useProctoringActions } from "../useProctoring";
import { formatDuration, formatTimeLeft } from "../utils";
import { LockedDialog } from "./LockedDialog";

const EXTEND_MINUTES = 5;

/** Covers the app during a break, so nobody can keep working with the camera off. */
export const AwayDialog = ({ state }: { state: ProctoringState }) => {
  const actions = useProctoringActions();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const notified = useRef(false);
  const endsAt = new Date(state.activeBreak!.plannedEndAt).getTime();
  const serverNow = now + state.clockOffsetMs;
  const { text, over } = formatTimeLeft(endsAt, serverNow);
  const awayMs = Math.max(0, serverNow - new Date(state.activeBreak!.startedAt).getTime());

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

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <LockedDialog
      title="You are away"
      description="Your camera and screen sharing are off. Press I'm back to continue working."
    >
      <div role="timer">
        <p className="text-2xl font-semibold tabular-nums">
          Away for {formatDuration(Math.floor(awayMs / 1000))}
        </p>
        <p className={`text-sm tabular-nums ${over ? "text-red-600" : "text-muted-foreground"}`}>
          {over ? `Break over by ${text}` : `${text} left`}
        </p>
      </div>
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy} onClick={() => run(actions.endBreak)}>
          I&apos;m back
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => run(() => actions.extendBreak(EXTEND_MINUTES))}
        >
          +{EXTEND_MINUTES} min
        </Button>
      </div>
    </LockedDialog>
  );
};
