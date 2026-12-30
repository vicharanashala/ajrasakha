import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { GdbDetailView } from "./GdbDetailView";

// A fixed (accepted) item, the state in which "Push to GDB" is offered.
const fixedItem = {
  _id: "693cf6fc1f1d4023652f6f3d",
  answerId: "693cf6fc1f1d4023652f6f3d",
  questionId: "693ce8601f1d4023652f6eb2",
  question: "What are the most dangerous weed plants in Punjab?",
  answer: "Original answer text.",
  correctedAnswer: "Corrected answer text.",
  status: "fixed",
  state: "Punjab",
  crop: "Wheat",
  domain: "Weed Management",
  sources: [],
  checks: [],
  pushedAt: null,
  sourcesEdited: false,
  correctionChanged: false,
} as any;

const renderView = (pushError: string | null) =>
  render(
    <GdbDetailView
      item={fixedItem}
      onBack={vi.fn()}
      onAccept={vi.fn()}
      onDismiss={vi.fn()}
      onSaveCorrection={vi.fn()}
      onEditFlag={vi.fn()}
      onSaveSources={vi.fn()}
      onPush={vi.fn()}
      pushError={pushError}
      onEditQuestion={vi.fn()}
      onDraftWithAi={vi.fn()}
      onDraftFromLibrary={vi.fn()}
      onOpenLibraryDocument={vi.fn()}
    />,
  );

describe("GdbDetailView push error", () => {
  it("shows the server's push error next to the Push to GDB button", () => {
    const message =
      'This question\'s district "Not specified" is not registered in the system. Please add the correct district from the LGD Management section before approving this answer.';
    renderView(message);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(message);
    expect(screen.getByRole("button", { name: /Push to GDB/ })).toBeTruthy();
  });

  it("shows no error when the last push succeeded or has not run", () => {
    renderView(null);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
