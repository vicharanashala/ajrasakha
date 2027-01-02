import { useEffect, useRef } from "react";
import { toast } from "@/shared/components/toast";
import { createAbsenceTimer } from "./absence";
import { proctoringApi } from "./api";
import { countFaces } from "./camera";
import { useProctoringStore } from "./store";
import type { ProctoringState } from "./types";

const LOOK_MS = 1000;
const RETRY_MS = 10_000;

/**
 * Watches the camera about once a second, entirely in the browser. Talks to the server only to start,
 * confirm and end an incident.
 */
export function useLiveDetection(
  active: boolean,
  state: ProctoringState,
  save: (state: ProctoringState | null) => void,
) {
  // The loop reads the newest state without restarting, which would lose the time away.
  const latest = useRef({ state, save });
  latest.current = { state, save };

  useEffect(() => {
    if (!active) return;
    const { absenceSeconds, incidentConfirmSeconds, incidentSince, clockOffsetMs } =
      latest.current.state;
    const incidentMs = absenceSeconds.incident * 1000;
    // After a reload, an incident that is still open carries on until the person is seen.
    let incidentOpen = Boolean(incidentSince);
    const incidentAwayMs = incidentSince
      ? Date.now() + clockOffsetMs - new Date(incidentSince).getTime()
      : 0;
    const absence = createAbsenceTimer(
      Math.max(useProctoringStore.getState().awayMs, incidentAwayMs),
    );
    let nextConfirmAt = 0;
    let retryAt = 0;
    let sending = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    // Requests run beside the loop, so a slow server never delays the live status.
    const send = async (action: () => Promise<void>) => {
      sending = true;
      try {
        await action();
      } catch (error) {
        console.warn("[proctoring] Could not reach the server, trying again:", error);
        retryAt = Date.now() + RETRY_MS;
      } finally {
        sending = false;
      }
    };

    const look = async () => {
      const faces = await countFaces();
      if (stopped) return;
      const now = Date.now();
      const awayMs = absence.update(faces, now);
      useProctoringStore.setState({ awayMs });
      if (faces === null || sending || now < retryAt) return;

      if (incidentOpen && faces > 0) {
        void send(async () => {
          const next = await proctoringApi.endIncident();
          incidentOpen = false;
          if (stopped) return;
          latest.current.save(next);
          toast.warning("Welcome back. The incident has ended.");
        });
      } else if (faces === 0 && awayMs >= incidentMs && (!incidentOpen || now >= nextConfirmAt)) {
        void send(async () => {
          const next = await proctoringApi.reportIncident(Math.floor(awayMs / 1000));
          incidentOpen = true;
          nextConfirmAt = Date.now() + incidentConfirmSeconds * 1000;
          if (!stopped) latest.current.save(next);
        });
      }
    };

    const loop = async () => {
      try {
        await look();
      } catch (error) {
        console.warn("[proctoring] Camera check failed:", error);
      }
      if (!stopped) timer = setTimeout(loop, LOOK_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active]);
}
