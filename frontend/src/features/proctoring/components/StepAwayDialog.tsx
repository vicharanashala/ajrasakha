import { useState } from "react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import type { BreakReason, ProctoringState } from "../types";

const MINUTE_OPTIONS = [5, 10, 15, 30];
const REASONS: { value: BreakReason; label: string }[] = [
  { value: "tea", label: "Tea" },
  { value: "lunch", label: "Lunch" },
  { value: "prayer", label: "Prayer" },
  { value: "call", label: "Call" },
  { value: "other", label: "Other" },
];

export const StepAwayDialog = ({
  state,
  onStart,
  onClose,
}: {
  state: ProctoringState;
  onStart: (minutes: number, reason: BreakReason) => Promise<boolean>;
  onClose: () => void;
}) => {
  const [minutes, setMinutes] = useState("10");
  const [reason, setReason] = useState<BreakReason>("tea");
  const [saving, setSaving] = useState(false);

  const value = Number(minutes);
  const valid = Number.isInteger(value) && value >= 1 && value <= state.maxBreakMinutes;
  const total = state.breakMinutesUsedToday + (valid ? value : 0);

  const start = async () => {
    setSaving(true);
    const started = await onStart(value, reason);
    setSaving(false);
    if (started) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Step away</DialogTitle>
          <DialogDescription>
            Your camera and screen sharing turn off, and the app is locked until you come back. For more than{" "}
            {state.maxBreakMinutes} minutes, check out or log out instead.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <p className="text-sm font-medium">How long?</p>
          <div className="flex flex-wrap items-center gap-2">
            {MINUTE_OPTIONS.map((option) => (
              <Button
                key={option}
                size="sm"
                variant={value === option ? "default" : "outline"}
                aria-pressed={value === option}
                onClick={() => setMinutes(String(option))}
              >
                {option} min
              </Button>
            ))}
            <Input
              type="number"
              aria-label="Minutes away"
              min={1}
              max={state.maxBreakMinutes}
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
              className="h-8 w-20"
            />
          </div>
          {!valid && (
            <p className="text-sm text-red-600">
              Enter a whole number from 1 to {state.maxBreakMinutes}.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Reason</p>
          <div className="flex flex-wrap gap-2">
            {REASONS.map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={reason === option.value ? "default" : "outline"}
                aria-pressed={reason === option.value}
                onClick={() => setReason(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>

        <p
          className={`text-sm ${total > state.breakDailyLimitMinutes ? "text-amber-600" : "text-muted-foreground"}`}
        >
          {state.breakMinutesUsedToday} of {state.breakDailyLimitMinutes} break minutes used today.
          {total > state.breakDailyLimitMinutes && " This break goes over the limit and will be noted."}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid || saving} onClick={start}>
            Start break
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
