import { create } from "zustand";
import type { SetupResult } from "./types";

interface ProctoringStore {
  /** "lost" means the camera should be on but is blocked, unplugged or stopped. */
  camera: "off" | "starting" | "on" | "lost";
  stream: MediaStream | null;
  /** True when recent checks could not see the expert. */
  promptPresence: boolean;
  /** Set while the setup dialog is open; called with null when the expert cancels. */
  finishSetup: ((result: SetupResult | null) => void) | null;
  /** True from opening setup until the session is saved, so the camera is not closed in between. */
  checkingIn: boolean;
}

export const useProctoringStore = create<ProctoringStore>()(() => ({
  camera: "off",
  stream: null,
  promptPresence: false,
  finishSetup: null,
  checkingIn: false,
}));
