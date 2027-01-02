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

/** Opens the camera setup dialog and resolves when the expert finishes or cancels (null). */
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
        // Never undo a check-in because monitoring failed; the status pill offers a retry.
        toast.error(`Camera monitoring did not start: ${messageOf(error)}`);
      } finally {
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
      /**
       * Wraps check-in with camera setup. Runs checkIn directly when monitoring is off, or when its
       * state cannot be loaded, so a monitoring problem never stops anyone from working.
       */
      checkInWithCamera: async (checkIn: () => Promise<boolean>) => {
        const state = await queryClient
          .fetchQuery({ queryKey: PROCTORING_QUERY_KEY, queryFn: proctoringApi.getState })
          .catch((error) => {
            console.warn("[proctoring] Could not load state, checking in without it:", error);
            return null;
          });
        if (!state?.enabled) {
          await checkIn();
          return;
        }
        const setup = await requestSetup();
        if (!setup || !(await checkIn())) {
          cancelCheckIn();
          return;
        }
        await startMonitoring(setup);
      },
      /** For experts who are already checked in but have no camera session. */
      setUpCamera: async () => {
        const setup = await requestSetup();
        if (setup) await startMonitoring(setup);
        else cancelCheckIn();
      },
      checkOut: async () => {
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
