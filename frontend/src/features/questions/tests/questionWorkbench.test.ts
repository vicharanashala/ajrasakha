import { describe, it, expect, beforeEach } from "vitest";
import { mapReviewQuestionToRow } from "../utils/mapReviewLevel";
import { getLastNonNAIndex } from "../utils/getLastCompletedLevelIndex";
import { useQuestionTableStore, commonColumns, allModeColumns, reviewModeColumns } from "@/stores/all-questions";

describe("Reviewer Frontend - Questions & Workbench Module", () => {
  beforeEach(() => {
    // Reset columns visibility to true
    const store = useQuestionTableStore.getState();
    for (const key of [...commonColumns, ...allModeColumns, ...reviewModeColumns]) {
      store.setColumnVisibility(key, true);
    }
  });

  // --- Real-World Scenarios ---
  it("SC-Q-001: transforms backend ReviewLevelQuestion into table row model with duplicate detection", () => {
    const rawQuestion = {
      _id: "q-101",
      question: "What is the recommended dose of Chlorpyrifos for termites in wheat?",
      status: "under_review",
      moderatorAssignedAt: "2026-11-20T10:00:00.000Z",
      updatedAt: "2026-11-20T11:30:00.000Z",
      similarityScore: 0.94,
      referenceQuestionId: "ref-99",
      referenceQuestion: "Termite control in wheat crop?",
      referenceSource: "GDB-Archive",
      reviewLevels: [
        { level: "level_1", value: { time: "15m", yet_to_complete: false } },
        { level: "level_2", value: { time: "45m", yet_to_complete: true } },
        { level: "level_3", value: "NA" as const },
      ],
    };

    const row = mapReviewQuestionToRow(rawQuestion as any);

    expect(row._id).toBe("q-101");
    expect(row.question).toContain("Chlorpyrifos");
    expect(row.status).toBe("under_review");
    expect(row.isDuplicate).toBe(true);
    expect(row.levels[0]).toEqual({ time: "15m", yet_to_complete: false });
    expect(row.levels[1]).toEqual({ time: "45m", yet_to_complete: true });
    expect(row.levels[2]).toBe("NA");
  });

  it("SC-Q-002: identifies non-duplicate question when reference question or similarity score is missing", () => {
    const freshQuestion = {
      _id: "q-102",
      question: "How to treat yellow rust in northern wheat belt?",
      status: "unallocated",
      reviewLevels: [],
    };

    const row = mapReviewQuestionToRow(freshQuestion as any);
    expect(row.isDuplicate).toBe(false);
  });

  it("SC-Q-003: enables and toggles Reviewer Workbench column visibility preferences", () => {
    const store = useQuestionTableStore.getState();
    expect(store.visibleColumns.priority).toBe(true);

    store.toggleColumn("priority");
    expect(useQuestionTableStore.getState().visibleColumns.priority).toBe(false);

    store.setColumnVisibility("priority", true);
    expect(useQuestionTableStore.getState().visibleColumns.priority).toBe(true);
  });

  it("SC-Q-004: validates column separation between All Mode and Review Mode columns", () => {
    expect(commonColumns).toContain("sl_No");
    expect(commonColumns).toContain("question");
    expect(commonColumns).toContain("status");

    expect(allModeColumns).toContain("crop");
    expect(allModeColumns).toContain("domain");
    expect(allModeColumns).toContain("review_level");

    expect(reviewModeColumns).toContain("level_1");
    expect(reviewModeColumns).toContain("level_2");
    expect(reviewModeColumns).toContain("moderator_assigned");
  });

  // --- Adversarial Edge Cases ---
  it("EC-Q-001 [EDGE CASE]: getLastNonNAIndex safely handles all NA levels and empty array", () => {
    // Empty array
    expect(getLastNonNAIndex([])).toBeNull();

    // All NA
    const allNA = ["NA", "NA", "NA"] as const;
    expect(getLastNonNAIndex(allNA as any)).toBeNull();

    // Mix of NA and completed
    const mixed = [
      { time: "10m", yet_to_complete: false },
      "NA",
      { time: "25m", yet_to_complete: false },
      "NA",
    ] as const;
    expect(getLastNonNAIndex(mixed as any)).toBe(2);
  });

  it("EC-Q-002 [EDGE CASE]: getLastNonNAIndex ignores null or undefined values in review levels array", () => {
    const corruptLevels = [null, undefined, "NA", { time: "5m", yet_to_complete: false }] as any;
    expect(getLastNonNAIndex(corruptLevels)).toBe(3);
  });

  it("EC-Q-003 [EDGE CASE]: mapReviewQuestionToRow handles null timestamps and missing fields without throwing", () => {
    const bareQuestion = {
      _id: "q-bare",
      question: "Minimal Question",
      status: "created",
      reviewLevels: [],
    };

    const row = mapReviewQuestionToRow(bareQuestion as any);
    expect(row._id).toBe("q-bare");
    expect(row.moderatorAssignedAt).toBeNull();
    expect(row.updatedAt).toBeNull();
    expect(row.levels).toEqual([]);
    expect(row.isDuplicate).toBe(false);
  });

  it("EC-Q-004 [EDGE CASE]: supports partial similarity fields without false-positive duplicate flags", () => {
    // Has similarityScore but missing referenceQuestion and referenceSource
    const partialDuplicate = {
      _id: "q-partial",
      question: "Test question",
      similarityScore: 0.99,
      referenceQuestionId: null,
      referenceQuestion: null,
      referenceSource: null,
      reviewLevels: [],
    };

    const row = mapReviewQuestionToRow(partialDuplicate as any);
    expect(row.isDuplicate).toBe(false);
  });
});
