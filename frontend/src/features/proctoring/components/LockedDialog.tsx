import { useState, type ReactNode } from "react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { useBlockUser } from "@/hooks/api/user/useBlockUser";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useLogout } from "@/hooks/useLogout";
import { useProctoringActions } from "../useProctoring";

/** No close button, and above every other dialog in the app. */
export const LOCKED_DIALOG_PROPS = {
  showCloseButton: false,
  overlayClassName: "z-[1000]",
  className: "z-[1000]",
} as const;

/** Covers the app until the person does what it asks. The page underneath keeps its unsaved work. */
export const LockedDialog = ({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) => (
  <Dialog open>
    <DialogContent {...LOCKED_DIALOG_PROPS}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
    </DialogContent>
  </Dialog>
);

/** The only way past a locked dialog without a camera: experts check out, everyone else logs out. */
export const LeaveButton = () => {
  const { data: user } = useGetCurrentUser();
  const blockUser = useBlockUser();
  const { checkOut } = useProctoringActions();
  const logout = useLogout();
  const [busy, setBusy] = useState(false);
  const isExpert = user?.role === "expert";

  const leave = async () => {
    setBusy(true);
    try {
      if (isExpert && user?._id) {
        await blockUser.mutateAsync({ userId: user._id, action: "block" });
        await checkOut();
      } else {
        await logout();
      }
    } catch {
      /* the hook shows the error */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button variant="outline" disabled={busy} onClick={leave}>
      {isExpert ? "Check out" : "Log out"}
    </Button>
  );
};
