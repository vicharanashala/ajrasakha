import { useProctoringStore } from "./store";

// Held for as long as a tab shares the screen. Browsers release it when the tab closes, so other tabs
// can rely on it to know whether the screen is still shared.
const LOCK_NAME = "ajrasakha-screen-share";

let stream: MediaStream | null = null;
let releaseLock: (() => void) | null = null;

/** False on phones and tablets, whose browsers have no screen sharing. */
export const canShareScreen = () => Boolean(navigator.mediaDevices?.getDisplayMedia);

/**
 * Asks the person to share their entire screen. Must be called from a click. Returns a message when
 * it fails, otherwise null. The stream is only kept open: nothing reads, records or sends it.
 */
export async function shareScreen(): Promise<string | null> {
  let shared: MediaStream;
  try {
    const options: DisplayMediaStreamOptions & { monitorTypeSurfaces?: "include" } = {
      video: { displaySurface: "monitor" },
      audio: false,
      monitorTypeSurfaces: "include",
    };
    shared = await navigator.mediaDevices.getDisplayMedia(options);
  } catch (error) {
    console.warn("[proctoring] Screen sharing failed:", error);
    return "Your screen is not shared. Try again and choose Entire screen. On a Mac, also allow your browser under System Settings > Privacy & Security > Screen Recording.";
  }

  const track = shared.getVideoTracks()[0];
  const surface = track.getSettings().displaySurface;
  if (surface !== "monitor") {
    track.stop();
    return surface
      ? "You shared only a window or tab. Try again and choose Entire screen."
      : "This browser can't confirm that your entire screen is shared. Please use Chrome, Edge or Brave.";
  }

  stopScreen();
  stream = shared;
  void navigator.locks?.request(
    LOCK_NAME,
    { mode: "shared" },
    () => new Promise<void>((resolve) => (releaseLock = resolve)),
  );
  // Fires when the person presses the browser's "Stop sharing", not when we stop it ourselves.
  track.addEventListener("ended", () => {
    if (stream === shared) stopScreen();
  });
  useProctoringStore.setState({ screen: "on" });
  return null;
}

export function stopScreen(): void {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  releaseLock?.();
  releaseLock = null;
  useProctoringStore.setState({ screen: "off" });
}

/** Updates the store when another tab starts or stops sharing. */
export async function checkOtherTabs(): Promise<void> {
  if (stream) return;
  const { held = [] } = (await navigator.locks?.query()) ?? {};
  // Sharing may have started here while we were asking.
  if (stream) return;
  const elsewhere = held.some((lock) => lock.name === LOCK_NAME);
  useProctoringStore.setState({ screen: elsewhere ? "elsewhere" : "off" });
}
