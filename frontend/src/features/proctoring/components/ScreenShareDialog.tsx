import { useState } from "react";
import { MonitorUp, TriangleAlert } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { shareScreen } from "../screen";
import { LeaveButton, LockedDialog } from "./LockedDialog";

/** Shown until the entire screen is shared. Browsers ask again after every page reload. */
export const ScreenShareDialog = () => {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const share = async () => {
    setBusy(true);
    setError(await shareScreen());
    setBusy(false);
  };

  return (
    <LockedDialog
      title="Share your entire screen"
      description="Screen sharing must stay on while you work. We do not view, record or save your screen."
    >
      <p className="text-sm text-muted-foreground">
        In the next window, choose <strong>Entire screen</strong>, not a window or tab. Your browser
        asks again if you reload this page.
      </p>
      <p role="status" className="flex items-start gap-2 text-sm text-red-600 empty:hidden">
        {error && (
          <>
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </>
        )}
      </p>
      <div className="flex justify-end gap-2">
        <LeaveButton />
        <Button disabled={busy} onClick={share}>
          <MonitorUp className="h-4 w-4" /> Share screen
        </Button>
      </div>
    </LockedDialog>
  );
};
