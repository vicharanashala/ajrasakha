/** A longer pause means the computer slept or the tab was frozen, so nobody was watching. */
const MAX_GAP_MS = 90_000;

/**
 * Adds up how long nobody has been in view. Time counts only between two looks that both found nobody,
 * so time when the camera could not be read is never held against anyone.
 */
export function createAbsenceTimer(initialMs = 0) {
  let awayMs = initialMs;
  let lastMissAt: number | null = null;

  return {
    /** faces is null when there was no new camera image to judge. Returns the time away. */
    update(faces: number | null, now: number): number {
      if (faces === null) {
        lastMissAt = null;
      } else if (faces > 0) {
        awayMs = 0;
        lastMissAt = null;
      } else {
        const gap = lastMissAt === null ? 0 : now - lastMissAt;
        if (gap <= MAX_GAP_MS) awayMs += gap;
        lastMissAt = now;
      }
      return awayMs;
    },
  };
}
