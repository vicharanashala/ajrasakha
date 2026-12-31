import { describe, expect, it, vi } from "vitest";
import { actionForReview, celebrateAction, onFestiveAction } from "./festiveActions";

describe("celebrateAction", () => {
  it("does nothing when no festive theme is listening", () => {
    expect(() => celebrateAction("submit")).not.toThrow();
  });

  it("reaches listeners until they unsubscribe", () => {
    const listener = vi.fn();
    const stop = onFestiveAction(listener);
    celebrateAction("accept");
    stop();
    celebrateAction("reject");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("accept");
  });
});

describe("actionForReview", () => {
  it("maps review statuses and treats a missing one as a new answer", () => {
    expect(actionForReview("accepted")).toBe("accept");
    expect(actionForReview("rejected")).toBe("reject");
    expect(actionForReview("modified")).toBe("modify");
    expect(actionForReview(undefined)).toBe("submit");
  });
});
