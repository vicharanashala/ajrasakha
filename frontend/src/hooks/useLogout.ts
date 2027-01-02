import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useProctoringActions } from "@/features/proctoring/useProctoring";
import { useAuthStore } from "@/stores/auth-store";

/** Ends camera monitoring while the login still works, then logs out and opens the login page. */
export const useLogout = () => {
  const { logout, clearUser } = useAuthStore();
  const { checkOut } = useProctoringActions();
  const navigate = useNavigate();

  return useCallback(async () => {
    await checkOut();
    await logout();
    clearUser();
    navigate({ to: "/auth" });
  }, [checkOut, logout, clearUser, navigate]);
};
