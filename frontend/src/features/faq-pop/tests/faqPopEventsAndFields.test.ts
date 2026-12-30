import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  EDITABLE_DOCUMENT_ONLY_FIELDS,
  DOCUMENT_METADATA_FIELDS,
  displayStateName,
} from "../components/DocumentManagement/fields";
import {
  subscribeDashboardEvents,
  isDashboardEventsHealthy,
} from "../dashboardEvents";

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  listeners: Record<string, Array<(e: any) => void>> = {};
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: (e: any) => void) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(fn);
  }

  emit(type: string, data?: any) {
    for (const fn of this.listeners[type] || []) {
      fn(data !== undefined ? { data: JSON.stringify(data) } : {});
    }
  }

  close() {
    this.closed = true;
  }
}

describe("Reviewer Frontend - FAQ/POP Document Metadata & SSE Backoff (#1554, #1565)", () => {
  const originalEventSource = globalThis.EventSource;

  beforeEach(() => {
    MockEventSource.instances = [];
    (globalThis as any).EventSource = MockEventSource;
  });

  afterEach(() => {
    (globalThis as any).EventSource = originalEventSource;
  });

  it("SC-POP-001: includes ministry_or_department_id in editable document fields and hides 'Central' in grid display", () => {
    const ministryField = EDITABLE_DOCUMENT_ONLY_FIELDS.find(
      (f) => f.key === "ministry_or_department_id",
    );
    expect(ministryField).toBeDefined();
    expect(ministryField?.group).toBe("Advisory Details");
    expect(DOCUMENT_METADATA_FIELDS.some((f) => f.key === "advisory_type")).toBe(true);

    expect(displayStateName("Central")).toBe("");
    expect(displayStateName("Punjab")).toBe("Punjab");
    expect(displayStateName(null)).toBe("");
  });

  it("SC-POP-002: tracks SSE connection health on open/error so callers pause fallback polling when SSE is healthy", () => {
    const onOpen = vi.fn();
    const onUpload = vi.fn();

    expect(isDashboardEventsHealthy()).toBe(false);
    const unsub = subscribeDashboardEvents({ open: onOpen, upload: onUpload });

    const es = MockEventSource.instances[0];
    expect(es).toBeDefined();
    es.emit("open");
    expect(isDashboardEventsHealthy()).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);

    es.emit("upload", { id: "u-1" });
    expect(onUpload).toHaveBeenCalledWith({ id: "u-1" });

    es.emit("error");
    expect(isDashboardEventsHealthy()).toBe(false);

    unsub();
    expect(es.closed).toBe(true);
  });
});
