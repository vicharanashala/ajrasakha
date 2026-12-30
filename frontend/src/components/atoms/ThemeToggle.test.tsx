import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFestiveThemeStore } from "@/stores/festive-theme-store";
import { ThemeToggleCompact } from "./ThemeToggle";

describe("theme button pointer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T10:00:00+05:30"));
    useFestiveThemeStore.setState({ themeHintSeenSeasonId: null });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("stays closed once dismissed", () => {
    const first = render(<ThemeToggleCompact />);
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("note")).toBeNull();

    first.unmount();
    render(<ThemeToggleCompact />);
    expect(screen.queryByRole("note")).toBeNull();
  });
});
