import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useAuthStore } from "@/stores/auth-store";
import { CONSENT_VERSION } from "./api";
import { closeCamera, openCamera } from "./camera";
import { AbsenceWarning } from "./components/AbsenceWarning";
import { AwayDialog } from "./components/AwayDialog";
import { CameraLostDialog } from "./components/CameraLostDialog";
import { CameraSetupDialog } from "./components/CameraSetupDialog";
import { CheckInDialog } from "./components/CheckInDialog";
import { MonitoringPill } from "./components/MonitoringPill";
import { ScreenShareDialog } from "./components/ScreenShareDialog";
import { canShareScreen, checkOtherTabs, stopScreen } from "./screen";
import { useProctoringStore } from "./store";
import type { ProctoringState } from "./types";
import {
  PROCTORING_QUERY_KEY,
  proctoringChannel,
  useProctoringActions,
  useProctoringState,
} from "./useProctoring";
import { useLiveDetection } from "./useLiveDetection";
import { hasCheckInFlag } from "./utils";

const OTHER_TABS_POLL_MS = 3000;

/** Mounted once at the app root, so moving between pages does not restart the camera. */
export const ProctoringRoot = () => {
  const isLoggedIn = useAuthStore((s) => Boolean(s.user));
  const { data: user, refetch: refetchUser } = useGetCurrentUser({ enabled: isLoggedIn });
  const { data: state } = useProctoringState(isLoggedIn && Boolean(user));

  if (!isLoggedIn || !user || !state?.enabled) return null;
  const checkedOut = hasCheckInFlag(user.role) && user.isBlocked !== false;
  return (
    <>
      <CameraSetupDialog />
      <Monitor state={state} checkedOut={checkedOut} refetchUser={refetchUser} />
    </>
  );
};

const Monitor = ({
  state,
  checkedOut,
  refetchUser,
}: {
  state: ProctoringState;
  /** True when the person's availability flag says they are checked out, whatever the session says. */
  checkedOut: boolean;
  refetchUser: ReturnType<typeof useGetCurrentUser>["refetch"];
}) => {
  const queryClient = useQueryClient();
  const camera = useProctoringStore((s) => s.camera);
  const checkingIn = useProctoringStore((s) => s.checkingIn);
  const { endSession, save } = useProctoringActions();

  const screen = useProctoringStore((s) => s.screen);

  // A session from before the notice changed does not count: the person has to agree again.
  const checkedIn = state.session?.consentVersion === CONSENT_VERSION && !checkedOut;
  const wantsCamera = checkedIn && !state.activeBreak;
  const monitoring = wantsCamera && camera === "on";

  // Logging out unmounts this component, which must also stop the camera and screen and close setup.
  useEffect(
    () => () => {
      closeCamera();
      stopScreen();
      useProctoringStore.setState({ finishSetup: null, checkingIn: false });
    },
    [],
  );

  // Closes setup here when the person finished checking in through another tab.
  useEffect(() => {
    if (checkedIn) useProctoringStore.getState().finishSetup?.(null);
  }, [checkedIn]);

  // A dashboard button or an admin can also check someone out. The flag is read again first, because
  // right after a check-in in another tab ours can be out of date.
  const endedElsewhere = Boolean(state.session) && checkedOut && !checkingIn;
  useEffect(() => {
    if (!endedElsewhere) return;
    void refetchUser().then(({ data, isSuccess }) => {
      if (isSuccess && data?.isBlocked !== false) return endSession();
    });
  }, [endedElsewhere, refetchUser, endSession]);

  useEffect(() => {
    if (!proctoringChannel) return;
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: PROCTORING_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["user"], exact: true });
    };
    proctoringChannel.addEventListener("message", refresh);
    return () => proctoringChannel?.removeEventListener("message", refresh);
  }, [queryClient]);

  useEffect(() => {
    if (checkingIn) return;
    const current = useProctoringStore.getState().camera;
    if (wantsCamera && current === "off") void openCamera();
    if (!wantsCamera && current !== "off") closeCamera();
  }, [wantsCamera, checkingIn, camera]);

  const wantsScreen = wantsCamera && !checkingIn && canShareScreen();
  useEffect(() => {
    if (!wantsScreen) return;
    const check = () =>
      checkOtherTabs().catch((error) => console.warn("[proctoring] Tab check failed:", error));
    void check();
    const interval = setInterval(check, OTHER_TABS_POLL_MS);
    return () => {
      clearInterval(interval);
      stopScreen();
    };
  }, [wantsScreen]);

  useLiveDetection(monitoring, state, save);

  // Keeps the dialog in place while the camera is being retried, so an error message is not lost.
  const [cameraLost, setCameraLost] = useState(false);
  useEffect(() => {
    if (camera === "lost") setCameraLost(true);
    if (camera === "on" || camera === "off") setCameraLost(false);
  }, [camera]);

  if (checkingIn) return null;
  if (!checkedIn) return <CheckInDialog />;
  if (state.activeBreak) return <AwayDialog state={state} />;
  if (cameraLost) return <CameraLostDialog />;
  return (
    <>
      <AbsenceWarning state={state} />
      <MonitoringPill state={state} />
      {wantsScreen && screen === "off" && <ScreenShareDialog />}
    </>
  );
};
