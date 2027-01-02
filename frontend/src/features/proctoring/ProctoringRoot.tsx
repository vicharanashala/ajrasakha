import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useAuthStore } from "@/stores/auth-store";
import { CONSENT_VERSION, proctoringApi } from "./api";
import { closeCamera, openCamera } from "./camera";
import { AbsenceWarning } from "./components/AbsenceWarning";
import { AwayDialog } from "./components/AwayDialog";
import { CameraLostDialog } from "./components/CameraLostDialog";
import { CameraSetupDialog } from "./components/CameraSetupDialog";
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

const OTHER_TABS_POLL_MS = 3000;

/** Mounted once at the app root, so moving between pages does not restart the camera. */
export const ProctoringRoot = () => {
  const isLoggedIn = useAuthStore((s) => Boolean(s.user));
  const { data: user } = useGetCurrentUser({ enabled: isLoggedIn });
  const { data: state } = useProctoringState(isLoggedIn && Boolean(user));

  if (!isLoggedIn || !user || !state?.enabled) return null;
  // Experts work between check-in and check-out (isBlocked === false means checked in). Everyone else
  // works for as long as they are logged in.
  const working = user.role !== "expert" || user.isBlocked === false;
  return (
    <>
      <CameraSetupDialog />
      <Monitor state={state} working={working} />
    </>
  );
};

const Monitor = ({ state, working }: { state: ProctoringState; working: boolean }) => {
  const queryClient = useQueryClient();
  const camera = useProctoringStore((s) => s.camera);
  const checkingIn = useProctoringStore((s) => s.checkingIn);
  const { setUpCamera, save } = useProctoringActions();

  const screen = useProctoringStore((s) => s.screen);

  // A session from before the notice changed does not count: the person has to agree again.
  const hasSession = state.session?.consentVersion === CONSENT_VERSION;
  const needsSetup = working && !hasSession;
  const wantsCamera = working && hasSession && !state.activeBreak;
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

  // Setup opens by itself and stays until there is a session. It closes if the person checks out, or
  // finishes setup in another tab.
  useEffect(() => {
    if (needsSetup && !checkingIn) void setUpCamera();
    const { finishSetup, setupRequired } = useProctoringStore.getState();
    if (!needsSetup && setupRequired) finishSetup?.(null);
  }, [needsSetup, checkingIn, setUpCamera]);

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

  useEffect(() => {
    if (!wantsCamera || checkingIn || camera !== "lost") return;
    proctoringApi
      .recordCheck("camera_off")
      .catch((error) => console.warn("[proctoring] Could not report camera off:", error));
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

  if (!working || checkingIn || !hasSession) return null;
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
