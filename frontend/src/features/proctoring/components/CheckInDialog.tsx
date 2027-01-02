import { useState } from "react";
import { Clock } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { Checkbox } from "@/components/atoms/checkbox";
import { useLogout } from "@/hooks/useLogout";
import { useCheckInOut } from "../useCheckInOut";
import { LockedDialog } from "./LockedDialog";

/** Covers the app after login and after check-out, because everyone has to check in to work. */
export const CheckInDialog = () => {
  const { checkIn } = useCheckInOut();
  const logout = useLogout();
  const [leaving, setLeaving] = useState(false);
  const [agreed, setAgreed] = useState(false);

  return (
    <LockedDialog
      title="Check in to start working"
      description="Your camera and screen sharing turn on when you check in, and off when you check out."
    >
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
        <Checkbox
          className="mt-0.5 border-primary"
          checked={agreed}
          onCheckedChange={(checked) => setAgreed(checked === true)}
        />
        I agree to the use of my camera and screen share while I am checked in.
      </label>
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            void logout().finally(() => setLeaving(false));
          }}
        >
          Log out
        </Button>
        <Button disabled={!agreed || leaving} onClick={checkIn}>
          <Clock className="h-4 w-4" /> Check in
        </Button>
      </div>
    </LockedDialog>
  );
};
