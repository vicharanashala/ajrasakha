import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { TtsControls } from "./components/TtsControls";
import { VoiceInputButton } from "./components/VoiceInputButton";
import { useSpeechRecognition } from "./hooks/useSpeechRecognition";
import { useSpeechSynthesis } from "./hooks/useSpeechSynthesis";
import { getSpeechPlayback, setSpeechPlaybackForTesting } from "./services/speechPlayback";
import { SpeechPlaybackController } from "./services/speechSynthesisService";
import { createFakeUtterance, FakeRecognition, FakeSynth } from "./services/testFakes";

type SpeechGlobals = { SpeechRecognition?: unknown };
const speechGlobals = globalThis as unknown as SpeechGlobals;

const EN = { lang: "en-IN", name: "English India" };

const installPlayback = (synth: FakeSynth | null) => {
  setSpeechPlaybackForTesting(
    new SpeechPlaybackController({
      synth,
      createUtterance: createFakeUtterance,
      voiceWaitMs: 10,
    })
  );
};

beforeEach(() => {
  FakeRecognition.reset();
  delete speechGlobals.SpeechRecognition; // unsupported unless a test opts in
});

afterEach(() => {
  delete speechGlobals.SpeechRecognition;
  setSpeechPlaybackForTesting(null);
});

// ── useSpeechRecognition ─────────────────────────────────────────────────────

describe("useSpeechRecognition", () => {
  it("reports unsupported without throwing when the browser has no engine", () => {
    const { result } = renderHook(() => useSpeechRecognition({ onTranscript: () => {} }));
    expect(result.current.isSupported).toBe(false);
    expect(result.current.state).toBe("unsupported");

    act(() => result.current.start()); // must be a harmless no-op
    expect(result.current.state).toBe("unsupported");
  });

  it("releases the microphone when the component unmounts mid-recording", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const { result, unmount } = renderHook(() =>
      useSpeechRecognition({ onTranscript: () => {} })
    );

    act(() => result.current.start());
    expect(result.current.state).toBe("listening");
    const engine = FakeRecognition.last;

    unmount();
    expect(engine.aborted).toBe(true);
  });

  it("delivers the transcript to the latest onTranscript callback", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const calls: string[] = [];
    const { result, rerender } = renderHook(
      ({ tag }) => useSpeechRecognition({ onTranscript: (t) => calls.push(`${tag}:${t}`) }),
      { initialProps: { tag: "old" } }
    );

    act(() => result.current.start());
    rerender({ tag: "new" }); // callback identity changes mid-session

    act(() => {
      FakeRecognition.last.emitResult([{ text: "hello farmer", isFinal: true }]);
      result.current.stop();
    });
    act(() => FakeRecognition.last.emitEnd());

    expect(calls).toEqual(["new:hello farmer"]);
    expect(result.current.state).toBe("idle");
  });

  it("uses the requested locale", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const { result } = renderHook(() =>
      useSpeechRecognition({ lang: "te-IN", onTranscript: () => {} })
    );
    act(() => result.current.start());
    expect(FakeRecognition.last.lang).toBe("te-IN");
  });
});

// ── useSpeechSynthesis ───────────────────────────────────────────────────────

describe("useSpeechSynthesis", () => {
  it("playing a second response stops the first (single stream)", async () => {
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    const a = renderHook(() => useSpeechSynthesis("a"));
    const b = renderHook(() => useSpeechSynthesis("b"));

    await act(async () => a.result.current.play("First answer.", "en-IN"));
    act(() => synth.startActive());
    expect(a.result.current.state).toBe("playing");

    await act(async () => b.result.current.play("Second answer.", "en-IN"));
    expect(a.result.current.state).toBe("idle");
    expect(b.result.current.state).toBe("loading");
  });

  it("stops audio when the playing response unmounts", async () => {
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    const a = renderHook(() => useSpeechSynthesis("a"));

    await act(async () => a.result.current.play("An answer.", "en-IN"));
    act(() => synth.startActive());
    expect(getSpeechPlayback().getSnapshot().activeId).toBe("a");

    a.unmount();
    expect(getSpeechPlayback().getSnapshot().activeId).toBeNull();
    expect(synth.cancelCount).toBeGreaterThan(0);
  });

  it("does not silence another response when a non-playing one unmounts", async () => {
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    const a = renderHook(() => useSpeechSynthesis("a"));
    const b = renderHook(() => useSpeechSynthesis("b"));

    await act(async () => a.result.current.play("An answer.", "en-IN"));
    act(() => synth.startActive());

    b.unmount();
    expect(getSpeechPlayback().getSnapshot().activeId).toBe("a");
    expect(a.result.current.state).toBe("playing");
  });

  it("reports unsupported when there is no speech engine", () => {
    installPlayback(null);
    const { result } = renderHook(() => useSpeechSynthesis("a"));
    expect(result.current.supported).toBe(false);
    expect(result.current.state).toBe("unsupported");
  });
});

// ── VoiceInputButton ─────────────────────────────────────────────────────────

describe("VoiceInputButton", () => {
  it("is disabled with an explanation when unsupported, and never blocks typing", () => {
    render(
      <>
        <textarea aria-label="Question" />
        <VoiceInputButton onTranscript={() => {}} />
      </>
    );

    const button = screen.getByRole("button", {
      name: "Voice input is not supported in this browser",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    const field = screen.getByLabelText("Question") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "typed instead" } });
    expect(field.value).toBe("typed instead");
  });

  it("runs the start → listening → done flow and hands over the transcript", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const heard: string[] = [];
    render(<VoiceInputButton onTranscript={(t) => heard.push(t)} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    expect(screen.getByRole("status").textContent).toContain("Listening");

    act(() => FakeRecognition.last.emitResult([{ text: "neem oil dosage", isFinal: true }]));
    fireEvent.click(
      screen.getByRole("button", { name: "Stop recording and use what you said" })
    );
    act(() => FakeRecognition.last.emitEnd());

    expect(heard).toEqual(["neem oil dosage"]);
    expect(screen.getByRole("button", { name: "Start voice input" })).toBeTruthy();
  });

  it("cancel discards the transcript and releases the engine", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const heard: string[] = [];
    render(<VoiceInputButton onTranscript={(t) => heard.push(t)} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    const engine = FakeRecognition.last;
    act(() => engine.emitResult([{ text: "never mind", isFinal: true }]));
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel voice input and discard what you said" })
    );

    expect(engine.aborted).toBe(true);
    expect(heard).toEqual([]);
    expect(screen.getByRole("button", { name: "Start voice input" })).toBeTruthy();
  });

  it("shows a non-blocking message when microphone permission is denied", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    render(<VoiceInputButton onTranscript={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    act(() => FakeRecognition.last.emitError("not-allowed"));
    act(() => FakeRecognition.last.emitEnd());

    expect(screen.getByRole("status").textContent).toContain("Microphone access was blocked");
    // Retry stays available.
    const retry = screen.getByRole("button", { name: "Start voice input" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
  });

  it("stops any response audio when a new capture starts", async () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    const playback = renderHook(() => useSpeechSynthesis("a"));
    await act(async () => playback.result.current.play("An answer.", "en-IN"));
    act(() => synth.startActive());
    expect(getSpeechPlayback().getSnapshot().activeId).toBe("a");

    render(<VoiceInputButton onTranscript={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));

    expect(getSpeechPlayback().getSnapshot().activeId).toBeNull();
  });

  it("aborts recognition when unmounted while listening", () => {
    speechGlobals.SpeechRecognition = FakeRecognition;
    const { unmount } = render(<VoiceInputButton onTranscript={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    const engine = FakeRecognition.last;

    unmount();
    expect(engine.aborted).toBe(true);
  });
});

// ── TtsControls ──────────────────────────────────────────────────────────────

describe("TtsControls", () => {
  it("renders nothing when the browser has no speech engine (text stays readable)", () => {
    installPlayback(null);
    const { container } = render(<TtsControls id="a" text="Some answer." />);
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing for empty text", () => {
    installPlayback(new FakeSynth([EN]));
    const { container } = render(<TtsControls id="a" text="   " />);
    expect(container.firstChild).toBeNull();
  });

  it("offers Listen → Pause/Stop → Resume with accessible names", async () => {
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    render(<TtsControls id="a" text="Water the crop." />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Listen to this response" }));
    });
    act(() => synth.startActive());

    expect(screen.getByRole("button", { name: "Stop audio" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause audio" }));
    expect(synth.pauseCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Resume audio" }));
    expect(synth.resumeCount).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Stop audio" }));
    expect(screen.getByRole("button", { name: "Listen to this response" })).toBeTruthy();
  });

  it("only one response shows as playing at a time", async () => {
    const synth = new FakeSynth([EN]);
    installPlayback(synth);
    render(
      <>
        <TtsControls id="a" text="First answer." />
        <TtsControls id="b" text="Second answer." />
      </>
    );

    const listen = () => screen.getAllByRole("button", { name: "Listen to this response" });

    await act(async () => {
      fireEvent.click(listen()[0]);
    });
    act(() => synth.startActive());
    expect(screen.getAllByRole("button", { name: "Stop audio" })).toHaveLength(1);

    // Start the second; the first must fall back to "Listen".
    await act(async () => {
      fireEvent.click(listen()[0]); // the only remaining "Listen" belongs to response b
    });
    expect(getSpeechPlayback().getSnapshot().activeId).toBe("b");
    expect(listen()).toHaveLength(1);
  });

  it("shows a non-blocking notice when no voice pack exists for the language", async () => {
    installPlayback(new FakeSynth([EN]));
    render(<TtsControls id="a" text="నమస్కారం రైతు." />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Listen to this response" }));
    });

    expect(screen.getByRole("status").textContent).toContain("No voice is installed");
    // The control stays usable, so the user can retry after installing a voice.
    expect(screen.getByRole("button", { name: "Listen to this response" })).toBeTruthy();
  });
});
