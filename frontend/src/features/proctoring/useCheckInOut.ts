import { useCheckIn } from "@/hooks/api/performance/useCheckIn";
import { useBlockUser } from "@/hooks/api/user/useBlockUser";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useProctoringActions } from "./useProctoring";
import { hasCheckInFlag } from "./utils";

/**
 * Check-in and check-out for every role. A camera session is what counts as being checked in. Roles
 * that get questions assigned also have an availability flag (isBlocked), which is kept in step.
 */
export function useCheckInOut() {
  const { data: user } = useGetCurrentUser();
  const { mutateAsync: setBlocked } = useBlockUser();
  const { checkIn: saveCheckInTime } = useCheckIn();
  const { startWithCamera, endSession } = useProctoringActions();
  const flagged = hasCheckInFlag(user?.role);

  return {
    checkIn: () =>
      startWithCamera(async () => {
        if (!user?._id) return false;
        if (!flagged) return true;
        try {
          await setBlocked({ userId: user._id, action: "unblock" });
          await saveCheckInTime();
          return true;
        } catch {
          return false; // the hooks show the error
        }
      }),
    checkOut: async () => {
      if (!user?._id) return;
      try {
        if (flagged) await setBlocked({ userId: user._id, action: "block" });
        await endSession();
      } catch {
        /* the hook shows the error */
      }
    },
  };
}
