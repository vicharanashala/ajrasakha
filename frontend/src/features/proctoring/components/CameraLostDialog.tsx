import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { openCamera } from "../camera";
import { CheckOutButton, LockedDialog } from "./LockedDialog";

/** Shown when the camera stops, or cannot start after a reload, until it works again. */
export const CameraLostDialog = () => {
  const [error, setError] = useState<string | null>(null);

  return (
    <LockedDialog
      title="Your camera is off"
      description="A camera is required to continue. Your work on this page is kept."
    >
      <p role="status" className="flex items-start gap-2 text-sm text-red-600 empty:hidden">
        {error && (
          <>
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </>
        )}
      </p>
      <div className="flex justify-end gap-2">
        <CheckOutButton />
        <Button onClick={async () => setError(await openCamera())}>Turn camera on</Button>
      </div>
    </LockedDialog>
  );
};
