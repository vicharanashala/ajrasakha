import { describe, it, expect } from "vitest";
import { flattenAnswers } from "../utils/flattenAnswers";
import { getStatusStyles } from "../constants/allocationStatusStyleConfig";
import { getStatusInfo } from "../constants/rerouteStatusConfig";
import { diffWords } from "@/utils/wordDifference";

describe("Reviewer Frontend - Question Details & Consensus Review Module", () => {
  // --- Real-World Scenarios ---
  it("SC-QD-001: flattens multi-round submission history and sorts answers descending by createdAt", () => {
    const mockSubmission = {
      history: [
        {
          round: 1,
          answer: {
            _id: "ans-1",
            text: "Apply neem oil 5ml/litre water as botanical repellent.",
            createdAt: "2026-11-20T10:00:00.000Z",
            author: "Dr Sharma (Level 1)",
          },
        },
        {
          round: 2,
          answer: {
            _id: "ans-2",
            text: "Additionally, install pheromone traps @ 5 per acre.",
            createdAt: "2026-11-20T12:00:00.000Z",
            author: "Dr Verma (Level 2)",
          },
        },
      ],
    };

    const flattened = flattenAnswers(mockSubmission as any);
    expect(flattened).toHaveLength(2);
    // Descending order: ans-2 (12:00) before ans-1 (10:00)
    expect(flattened[0]._id).toBe("ans-2");
    expect(flattened[1]._id).toBe("ans-1");
  });

  it("SC-QD-002: provides valid UI styles for key allocation statuses (approved, answerCreated, modified)", () => {
    const approved = getStatusStyles("approved");
    expect(approved.container).toContain("bg-green-100");
    expect(approved.icon).toContain("text-green-700");

    const answerCreated = getStatusStyles("answerCreated");
    expect(answerCreated.container).toContain("bg-yellow-100");

    const modified = getStatusStyles("modified");
    expect(modified.container).toContain("bg-orange-100");
  });

  it("SC-QD-003: resolves reroute status icons, badges and display labels correctly", () => {
    const expertDone = getStatusInfo("expert_completed");
    expect(expertDone.label).toBe("Expert Completed");
    expect(expertDone.styles.badge).toContain("bg-green-100");

    const modApproved = getStatusInfo("moderator_approved");
    expect(modApproved.label).toBe("Moderator Approved");
    expect(modApproved.styles.badge).toContain("bg-emerald-100");

    const pending = getStatusInfo("pending");
    expect(pending.label).toBe("Pending");
    expect(pending.styles.badge).toContain("bg-yellow-100");
  });

  it("SC-QD-004: computes visual diff between original expert answer and peer modified answer", () => {
    const original = "Apply 2ml Rogor per litre";
    const revised = "Apply 2ml Dimethoate 30% EC per litre";

    const diff = diffWords(original, revised);
    expect(diff.length).toBeGreaterThan(0);

    const hasRemoved = diff.some((d) => d.type === "removed" && d.value.includes("Rogor"));
    const hasAdded = diff.some((d) => d.type === "added" && d.value.includes("Dimethoate"));

    expect(hasRemoved).toBe(true);
    expect(hasAdded).toBe(true);
  });

  // --- Adversarial Edge Cases ---
  it("EC-QD-001 [EDGE CASE]: flattenAnswers handles empty submission or history entries without answer object", () => {
    const emptySub = { history: [] };
    expect(flattenAnswers(emptySub as any)).toEqual([]);

    const noAnswerEntries = {
      history: [
        { round: 1, action: "viewed" },
        { round: 2, answer: null },
      ],
    };
    expect(flattenAnswers(noAnswerEntries as any)).toEqual([]);
  });

  it("EC-QD-002 [EDGE CASE]: flattenAnswers gracefully sorts entries when createdAt is missing or invalid date", () => {
    const corruptDatesSub = {
      history: [
        { round: 1, answer: { _id: "ans-valid", createdAt: "2026-11-20T10:00:00.000Z" } },
        { round: 2, answer: { _id: "ans-invalid-date", createdAt: "invalid-timestamp-string" } },
        { round: 3, answer: { _id: "ans-no-date" } },
      ],
    };

    expect(() => {
      const result = flattenAnswers(corruptDatesSub as any);
      expect(result).toHaveLength(3);
    }).not.toThrow();
  });

  it("EC-QD-003 [EDGE CASE]: getStatusStyles returns safe default styling for unknown or arbitrary status strings", () => {
    const unknown = getStatusStyles("completely_unrecognized_custom_status");
    expect(unknown).toBeDefined();
    expect(unknown.container).toContain("bg-muted");
    expect(unknown.badge).toBeDefined();
  });

  it("EC-QD-004 [EDGE CASE]: getStatusInfo falls back safely when given an empty or undefined status string", () => {
    // Should not throw or crash the UI
    expect(() => {
      getStatusInfo("");
      getStatusInfo("some_unregistered_event");
    }).not.toThrow();
  });
});
