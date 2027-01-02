import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { useAuthStore } from "@/stores/auth-store";
import { proctoringApi } from "./api";
import { closeCamera, countFaces, openCamera } from "./camera";
import { CameraSetupDialog } from "./components/CameraSetupDialog";
import { MonitoringPill } from "./components/MonitoringPill";
import { useProctoringStore } from "./store";
import type { ProctoringState } from "./types";
import { PROCTORING_QUERY_KEY, proctoringChannel, useProctoringState } from "./useProctoring";
import { randomDelayMs, toCheckResult } from "./utils";

const FIRST_CHECK_MS = 10_000;

/** Mounted once at the app root, so moving between pages does not restart the camera. */
export const ProctoringRoot = () => {
  const isLoggedIn = useAuthStore((s) => Boolean(s.user));
  const { data: user } = useGetCurrentUser({ enabled: isLoggedIn });
  const isExpert = isLoggedIn && user?.role === "expert";
  const { data: state } = useProctoringState(isExpert);

  if (!isExpert || !state?.enabled) return null;
  return (
    <>
      <CameraSetupDialog />
      {/* For experts, isBlocked === false means checked in. */}
      <Monitor state={state} checkedIn={user?.isBlocked === false} />
    </>
  );
};

const Monitor = ({ state, checkedIn }: { state: ProctoringState; checkedIn: boolean }) => {
  const queryClient = useQueryClient();
  const camera = useProctoringStore((s) => s.camera);
  const checkingIn = useProctoringStore((s) => s.checkingIn);

  const wantsCamera = checkedIn && state.session?.camera === "on" && !state.activeBreak;
  const monitoring = wantsCamera && camera === "on";

  // Logging out unmounts this component, which must also switch the camera off.
  useEffect(() => closeCamera, []);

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

  const runCheck = useCallback(async (): Promise<number | null> => {
    const sessionStream = useProctoringStore.getState().stream;
    const faces = await countFaces();
    if (faces === null) return null;
    const response = await proctoringApi.recordCheck(toCheckResult(faces));
    // Ignore a late answer if the camera was closed or restarted in the meantime.
    if (useProctoringStore.getState().stream === sessionStream) {
      useProctoringStore.setState({
        promptPresence: faces === 0 && Boolean(response?.promptPresence),
      });
    }
    return faces;
  }, []);

  const { min, max } = state.checkIntervalSeconds;
  useEffect(() => {
    if (!monitoring) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      try {
        await runCheck();
      } catch (error) {
        console.warn("[proctoring] Camera check failed:", error);
      }
      if (!stopped) timer = setTimeout(tick, randomDelayMs({ min, max }));
    };
    timer = setTimeout(tick, FIRST_CHECK_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [monitoring, min, max, runCheck]);

  const checkNow = useCallback(async () => {
    try {
      return Boolean(await runCheck());
    } catch (error) {
      console.warn("[proctoring] Camera check failed:", error);
      return false;
    }
  }, [runCheck]);

  if (!checkedIn || checkingIn) return null;
  return <MonitoringPill state={state} onCheckNow={checkNow} />;
};
