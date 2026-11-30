import { describe, it, expect, beforeEach } from "vitest";
import { useBulkUploadStore } from "@/stores/bulk-upload-store";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { useTranslateSettings } from "@/stores/translate-settings-store";

describe("Reviewer Frontend - Global Zustand Stores Module", () => {
  beforeEach(() => {
    useBulkUploadStore.getState().clearJob();
  });

  // --- Real-World Scenarios ---
  it("SC-STORE-001: manages complete lifecycle of a bulk question upload job", () => {
    const store = useBulkUploadStore.getState();

    // 1. Start job
    store.startJob({ jobId: "job-upload-901", total: 100, operationType: "upload" });
    let state = useBulkUploadStore.getState();
    expect(state.jobId).toBe("job-upload-901");
    expect(state.total).toBe(100);
    expect(state.status).toBe("running");
    expect(state.operationType).toBe("upload");
    expect(state.latestLog).toContain("Initializing background worker");

    // 2. Update progress
    store.updateProgress({ processed: 50, created: 48, duplicates: 2, latestLog: "Processed 50 rows..." });
    state = useBulkUploadStore.getState();
    expect(state.processed).toBe(50);
    expect(state.created).toBe(48);
    expect(state.duplicates).toBe(2);
    expect(state.latestLog).toBe("Processed 50 rows...");

    // 3. Finish job
    store.finishJob({ created: 96, duplicates: 4, failed: 0, status: "completed" });
    state = useBulkUploadStore.getState();
    expect(state.status).toBe("completed");
    expect(state.processed).toBe(100); // Sets to total
    expect(state.latestLog).toContain("All questions processed successfully");
  });

  it("SC-STORE-002: manages bulk delete operation with appropriate log messages", () => {
    const store = useBulkUploadStore.getState();

    store.startJob({ jobId: "job-del-101", total: 25, operationType: "delete" });
    let state = useBulkUploadStore.getState();
    expect(state.operationType).toBe("delete");
    expect(state.latestLog).toContain("bulk delete worker");

    store.finishJob({ deleted: 25, status: "completed" });
    state = useBulkUploadStore.getState();
    expect(state.status).toBe("completed");
    expect(state.latestLog).toContain("All selected questions deleted successfully");
  });

  it("SC-STORE-003: toggles minimization and auto-dismiss countdown for bulk operations drawer", () => {
    const store = useBulkUploadStore.getState();
    expect(store.isMinimized).toBe(false);

    store.toggleMinimize();
    expect(useBulkUploadStore.getState().isMinimized).toBe(true);

    store.toggleMinimize();
    expect(useBulkUploadStore.getState().isMinimized).toBe(false);

    store.setAutoDismissCountdown(5);
    expect(useBulkUploadStore.getState().autoDismissCountdown).toBe(5);
  });

  it("SC-STORE-004: manages festive theme and translation preferences", () => {
    const festiveStore = useFestiveThemeStore.getState();
    expect(festiveStore.hiddenSeasonId).toBeNull();
    festiveStore.setDecorationsHidden("diwali-2026", true);
    expect(useFestiveThemeStore.getState().hiddenSeasonId).toBe("diwali-2026");

    const translateStore = useTranslateSettings.getState();
    expect(translateStore.model).toBe("gemini-3.8-flash");

    // Change translation mode
    translateStore.setMode("batch");
    expect(useTranslateSettings.getState().mode).toBe("batch");
  });

  // --- Adversarial Edge Cases ---
  it("EC-STORE-001 [EDGE CASE]: updateProgress preserves unmentioned counters without resetting to zero", () => {
    const store = useBulkUploadStore.getState();
    store.startJob({ jobId: "job-preserve", total: 50 });

    store.updateProgress({ processed: 20, created: 18, duplicates: 2 });
    // Update only latestLog, without specifying created/duplicates
    store.updateProgress({ latestLog: "Verifying checksums..." });

    const state = useBulkUploadStore.getState();
    expect(state.created).toBe(18);
    expect(state.duplicates).toBe(2);
    expect(state.latestLog).toBe("Verifying checksums...");
  });

  it("EC-STORE-002 [EDGE CASE]: clearJob completely wipes state back to initial idle defaults", () => {
    const store = useBulkUploadStore.getState();
    store.startJob({ jobId: "job-to-clear", total: 1000 });
    store.updateProgress({ processed: 500, created: 490, failed: 10 });

    store.clearJob();
    const state = useBulkUploadStore.getState();
    expect(state.jobId).toBeNull();
    expect(state.status).toBe("idle");
    expect(state.total).toBe(0);
    expect(state.processed).toBe(0);
    expect(state.created).toBe(0);
    expect(state.failed).toBe(0);
    expect(state.latestLog).toBe("");
  });

  it("EC-STORE-003 [EDGE CASE]: finishJob with failed status produces descriptive warning log", () => {
    const store = useBulkUploadStore.getState();
    store.startJob({ jobId: "job-failed", total: 10 });
    store.finishJob({ created: 3, failed: 7, status: "failed" });

    const state = useBulkUploadStore.getState();
    expect(state.status).toBe("failed");
    expect(state.latestLog).toBe("Processing finished with some issues.");
  });
});
