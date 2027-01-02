import { useState } from "react";
import { Clock } from "lucide-react";
import { Button } from "@/components/atoms/button";
import { useLogout } from "@/hooks/useLogout";
import { useCheckInOut } from "../useCheckInOut";
import { LockedDialog } from "./LockedDialog";

/** Covers the app after login and after check-out, because everyone has to check in to work. */
export const CheckInDialog = () => {
  const { checkIn } = useCheckInOut();
  const logout = useLogout();
  const [leaving, setLeaving] = useState(false);

  return (
    <LockedDialog
      title="Check in to start working"
      description="Your camera and screen sharing turn on when you check in, and off when you check out."
    >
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
        <Button disabled={leaving} onClick={checkIn}>
          <Clock className="h-4 w-4" /> Check in
        </Button>
      </div>
    </LockedDialog>
  );
};
