import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/shared/components/toast";
import { CONSENT_VERSION, proctoringApi } from "./api";
import { closeCamera, countFaces, openCamera, takePhoto } from "./camera";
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
import { randomDelayMs, toCheckResult } from "./utils";

const FIRST_CHECK_MS = 10_000;
/** After a missed check we look this often, so the warning goes away soon after the person returns. */
const RETURN_CHECK_MS = 10_000;
/** While someone stays away, a new missed check is counted this often. */
const MISSED_CHECK_GAP_MS = 60_000;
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
  const { setUpCamera } = useProctoringActions();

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

  // After a reload, carries on counting from where the server is.
  const sessionId = state.session?.id;
  const serverMissedChecks = useRef(state.missedChecks);
  serverMissedChecks.current = state.missedChecks;
  useEffect(() => {
    if (monitoring) useProctoringStore.setState({ missedChecks: serverMissedChecks.current });
  }, [monitoring, sessionId]);

  const limit = state.missedChecksForIncident;
  const record = useCallback(
    async (faces: number) => {
      const { stream: sessionStream, missedChecks: before } = useProctoringStore.getState();
      // The picture leaves this device only with the check that makes this an incident.
      const photo = faces === 0 && before === limit - 1 ? takePhoto() : undefined;
      const response = await proctoringApi.recordCheck(toCheckResult(faces), photo);
      // Ignore a late answer if the camera was closed or restarted in the meantime.
      if (!response || useProctoringStore.getState().stream !== sessionStream) return;
      useProctoringStore.setState({ missedChecks: response.missedChecks });
      if (before >= limit && response.missedChecks === 0) {
        toast.warning("Welcome back. While you were out of view, an incident was reported.");
      }
    },
    [limit],
  );

  const { min, max } = state.checkIntervalSeconds;
  useEffect(() => {
    if (!monitoring) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let lastMissAt = 0;
    const tick = async () => {
      try {
        const faces = await countFaces();
        const missing = useProctoringStore.getState().missedChecks > 0;
        const countsNow = !missing || faces !== 0 || Date.now() - lastMissAt >= MISSED_CHECK_GAP_MS;
        if (faces !== null && countsNow && !stopped) {
          if (faces === 0) lastMissAt = Date.now();
          await record(faces);
        }
      } catch (error) {
        console.warn("[proctoring] Camera check failed:", error);
      }
      if (stopped) return;
      const missing = useProctoringStore.getState().missedChecks > 0;
      timer = setTimeout(tick, missing ? RETURN_CHECK_MS : randomDelayMs({ min, max }));
    };
    timer = setTimeout(tick, FIRST_CHECK_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [monitoring, min, max, record]);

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
      <AbsenceWarning limit={limit} />
      <MonitoringPill state={state} />
      {wantsScreen && screen === "off" && <ScreenShareDialog />}
    </>
  );
};
