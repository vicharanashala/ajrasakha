import { useState, type ReactNode } from "react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { useCheckInOut } from "../useCheckInOut";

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

export const CheckOutButton = ({ className }: { className?: string }) => {
  const { checkOut } = useCheckInOut();
  const [busy, setBusy] = useState(false);

  return (
    <Button
      variant="outline"
      className={className}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void checkOut().finally(() => setBusy(false));
      }}
    >
      Check out
    </Button>
  );
};
