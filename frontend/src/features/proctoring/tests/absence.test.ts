import { describe, expect, it } from "vitest";
import { createAbsenceTimer } from "../absence";

describe("createAbsenceTimer", () => {
  /** Each look is [seconds since start, faces]. Returns the seconds away after the last one. */
  const secondsAway = (looks: [number, number | null][], initialMs = 0) => {
    const timer = createAbsenceTimer(initialMs);
    return looks.map(([second, faces]) => timer.update(faces, second * 1000)).at(-1)! / 1000;
  };

  it.each<[string, [number, number | null][], number]>([
    ["counts time between looks that find nobody", [[0, 0], [1, 0], [2, 0]], 2],
    ["starts at zero on the first miss", [[0, 1], [5, 0]], 0],
    ["starts again once someone is seen", [[0, 0], [20, 0], [21, 1], [22, 0], [23, 0]], 1],
    ["counts slow looks in a background tab", [[0, 0], [60, 0], [120, 0]], 120],
    ["does not count time without an image", [[0, 0], [10, 0], [20, null], [50, 0], [51, 0]], 11],
    ["does not count time while the computer sleeps", [[0, 0], [10, 0], [4000, 0], [4001, 0]], 11],
  ])("%s", (_name, looks, expected) => {
    expect(secondsAway(looks)).toBe(expected);
  });

  it("carries on from an open incident after a reload", () => {
    expect(secondsAway([[0, 0], [1, 0]], 300_000)).toBe(301);
  });
});
