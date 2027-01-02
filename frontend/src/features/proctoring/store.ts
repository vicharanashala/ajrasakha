import { create } from "zustand";
import type { SetupResult } from "./types";

interface ProctoringStore {
  /** "lost" means the camera should be on but is blocked, unplugged or stopped. */
  camera: "off" | "starting" | "on" | "lost";
  stream: MediaStream | null;
  /** "elsewhere" means another tab of this app is sharing the screen. */
  screen: "checking" | "off" | "on" | "elsewhere";
  /** Checks in a row that found nobody. */
  missedChecks: number;
  /** Set while the setup dialog is open; called with null when setup is cancelled. */
  finishSetup: ((result: SetupResult | null) => void) | null;
  /** True when setup cannot be cancelled, because the person must have a camera to continue. */
  setupRequired: boolean;
  /** True from opening setup until the session is saved, so the camera is not closed in between. */
  checkingIn: boolean;
}

export const useProctoringStore = create<ProctoringStore>()(() => ({
  camera: "off",
  stream: null,
  screen: "checking",
  missedChecks: 0,
  finishSetup: null,
  setupRequired: false,
  checkingIn: false,
}));
