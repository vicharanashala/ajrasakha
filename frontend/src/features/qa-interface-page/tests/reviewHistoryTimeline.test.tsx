// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ExpandableText } from "../../../components/expandable-text";

describe("Reviewer Frontend - Review History Timeline ExpandableText (#1591)", () => {
  afterEach(() => {
    cleanup();
  });

  it("SC-QA-TIMELINE-001: shows View More button for answers exceeding ReviewHistoryTimeline maxLength (180 chars)", () => {
    const onToggle = vi.fn();
    const answer200 = "A".repeat(200);

    render(
      <ExpandableText
        text={answer200}
        maxLength={180}
        isExpanded={false}
        onToggle={onToggle}
      />,
    );

    const viewMoreBtn = screen.getByRole("button", { name: /View More/i });
    expect(viewMoreBtn).toBeDefined();
    expect(screen.getByText(`${"A".repeat(180)}...`)).toBeDefined();

    fireEvent.click(viewMoreBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("SC-QA-TIMELINE-002: renders full text and View Less when isExpanded is true", () => {
    const onToggle = vi.fn();
    const answer200 = "B".repeat(200);

    render(
      <ExpandableText
        text={answer200}
        maxLength={180}
        isExpanded={true}
        onToggle={onToggle}
      />,
    );

    expect(screen.getByText(answer200)).toBeDefined();
    const viewLessBtn = screen.getByRole("button", { name: /View Less/i });
    fireEvent.click(viewLessBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("EC-QA-TIMELINE-001 [EDGE CASE]: omits View More button when answer is at or below 180 chars", () => {
    render(<ExpandableText text={"C".repeat(180)} maxLength={180} isExpanded={false} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
