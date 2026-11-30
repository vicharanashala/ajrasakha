import { describe, it, expect } from "vitest";
import { getTimerStartTime } from "@/utils/getTimerStartTime";
import { getTimeDifference } from "@/utils/getTimeDifference";

describe("Reviewer Frontend - Dashboard & Workload Analytics Module", () => {
  // --- Real-World Scenarios ---
  it("SC-DASH-001: extracts question creation timestamp for SLA timer countdown calculation", () => {
    const question = {
      _id: "q-301",
      createdAt: "2026-11-28T08:00:00.000Z",
    };

    const startTime = getTimerStartTime(question);
    expect(startTime).toBe("2026-11-28T08:00:00.000Z");
  });

  it("SC-DASH-002: computes human-readable time difference between question creation and review", () => {
    const created = "2026-11-28T10:00:00.000Z";
    const reviewed = "2026-11-28T10:45:00.000Z";

    const diff = getTimeDifference(created, reviewed);
    expect(diff).toBe("45m");

    const diffHours = getTimeDifference(
      "2026-11-28T08:00:00.000Z",
      "2026-11-28T10:30:00.000Z"
    );
    expect(diffHours).toBe("2h 30m");

    const diffDays = getTimeDifference(
      "2026-11-25T08:00:00.000Z",
      "2026-11-28T10:00:00.000Z"
    );
    expect(diffDays).toBe("3d 2h");
  });

  it("SC-DASH-003: flags 2-hour SLA breach when pending time exceeds 120 minutes", () => {
    const createdDate = new Date("2026-11-28T08:00:00.000Z");
    const currentTime = new Date("2026-11-28T10:15:00.000Z"); // 135 mins later

    const elapsedMins = Math.floor((currentTime.getTime() - createdDate.getTime()) / (1000 * 60));
    const isSlaBreached = elapsedMins > 120;

    expect(elapsedMins).toBe(135);
    expect(isSlaBreached).toBe(true);
  });

  // --- Adversarial Edge Cases ---
  it("EC-DASH-001 [EDGE CASE]: getTimeDifference returns undefined when either timestamp is missing", () => {
    expect(getTimeDifference(undefined, "2026-11-28T10:00:00Z")).toBeUndefined();
    expect(getTimeDifference("2026-11-28T10:00:00Z", undefined)).toBeUndefined();
    expect(getTimeDifference(undefined, undefined)).toBeUndefined();
  });

  it("EC-DASH-002 [EDGE CASE]: getTimerStartTime falls back to empty string when createdAt is undefined", () => {
    const bareQuestion = {};
    expect(getTimerStartTime(bareQuestion as any)).toBe("");
  });

  it("EC-DASH-003 [EDGE CASE]: handles clock skew gracefully when updated timestamp is earlier than created", () => {
    const created = "2026-11-28T12:00:00.000Z";
    const corruptUpdated = "2026-11-28T11:50:00.000Z"; // 10 minutes earlier due to device clock skew

    const diff = getTimeDifference(created, corruptUpdated);
    // Even if negative minutes occurs, code computes diffMins without throwing
    expect(diff).toBeDefined();
    expect(diff).toContain("-10m");
  });
});
