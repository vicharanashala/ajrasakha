import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/components/toast";
import { proctoringApi } from "./api";
import { closeCamera } from "./camera";
import { useProctoringStore } from "./store";
import type { BreakReason, ProctoringState, SetupResult } from "./types";

export const PROCTORING_QUERY_KEY = ["proctoring", "me"];

/** Tells other open tabs to refresh, so their camera also stops on a break or check-out. */
export const proctoringChannel =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ajrasakha-proctoring");

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong";

export const useProctoringState = (enabled: boolean) =>
  useQuery<ProctoringState | null, Error>({
    queryKey: PROCTORING_QUERY_KEY,
    queryFn: proctoringApi.getState,
    enabled,
    refetchInterval: 60_000,
  });

/** Opens the camera setup dialog and resolves when the person finishes or cancels (null). */
const requestSetup = () =>
  new Promise<SetupResult | null>((resolve) => {
    useProctoringStore.setState({
      checkingIn: true,
      finishSetup: (result) => {
        useProctoringStore.setState({ finishSetup: null });
        resolve(result);
      },
    });
  });

const cancelCheckIn = () => {
  closeCamera();
  useProctoringStore.setState({ checkingIn: false });
};

export function useProctoringActions() {
  const queryClient = useQueryClient();

  const save = useCallback(
    (state: ProctoringState | null) => {
      queryClient.setQueryData(PROCTORING_QUERY_KEY, state);
      proctoringChannel?.postMessage("changed");
    },
    [queryClient],
  );

  return useMemo(() => {
    const startMonitoring = async (setup: SetupResult) => {
      try {
        save(await proctoringApi.startSession(setup));
      } catch (error) {
        toast.error(`You are not checked in: ${messageOf(error)}`);
      } finally {
        // React Query updates components on the next tick. Waiting for it stops a stale "no session"
        // from closing the camera again.
        await new Promise((resolve) => setTimeout(resolve));
        useProctoringStore.setState({ checkingIn: false });
      }
    };

    /** Runs an action that changes a break and shows the server's message if it is refused. */
    const change = async (action: () => Promise<ProctoringState | null>) => {
      try {
        save(await action());
        return true;
      } catch (error) {
        toast.error(messageOf(error));
        return false;
      }
    };

    return {
      save,
      /** Sets up the camera, saves the check-in, then starts the session. Does nothing if cancelled. */
      startWithCamera: async (saveCheckIn: () => Promise<boolean>) => {
        const setup = await requestSetup();
        if (setup && (await saveCheckIn())) await startMonitoring(setup);
        else cancelCheckIn();
      },
      /** Ends monitoring, at check-out or logout. */
      endSession: async () => {
        closeCamera();
        const state = queryClient.getQueryData<ProctoringState | null>(PROCTORING_QUERY_KEY);
        if (!state?.session) return;
        await change(proctoringApi.endSession);
      },
      startBreak: (minutes: number, reason: BreakReason) =>
        change(() => proctoringApi.startBreak(minutes, reason)),
      extendBreak: (minutes: number) => change(() => proctoringApi.extendBreak(minutes)),
      endBreak: () => change(proctoringApi.endBreak),
    };
  }, [queryClient, save]);
}
