import { describe, expect, it } from "vitest";
import {
  pickVoice,
  prepareSpeechText,
  selectPlayback,
  SpeechPlaybackController,
  splitIntoChunks,
  type PlaybackOptions,
} from "./speechSynthesisService";
import { createFakeUtterance, FakeSynth } from "./testFakes";

const EN = { lang: "en-IN", name: "English India" };
const HI = { lang: "hi-IN", name: "Hindi" };

const make = (voices = [EN, HI], options: PlaybackOptions = {}) => {
  const synth = new FakeSynth(voices);
  const controller = new SpeechPlaybackController({
    synth,
    createUtterance: createFakeUtterance,
    voiceWaitMs: 20,
    ...options,
  });
  return { synth, controller };
};

describe("SpeechPlaybackController", () => {
  it("is unsupported (and inert) without a speech engine", async () => {
    const controller = new SpeechPlaybackController({ synth: null });
    expect(controller.getSnapshot().supported).toBe(false);
    expect(controller.getSnapshot().state).toBe("unsupported");

    await controller.play("a", "Hello there.", "en-IN");
    controller.pause("a");
    controller.stop();

    expect(controller.getSnapshot().state).toBe("unsupported");
    expect(selectPlayback(controller.getSnapshot(), "a").supported).toBe(false);
  });

  it("walks idle → loading → playing → idle with the right voice and language", async () => {
    const { synth, controller } = make();
    const states: string[] = [controller.getSnapshot().state];
    controller.subscribe(() => states.push(controller.getSnapshot().state));

    await controller.play("a", "Water the crop.", "hi-IN");
    expect(controller.getSnapshot().state).toBe("loading");
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].lang).toBe("hi-IN");
    expect(synth.spoken[0].voice).toBe(HI);

    synth.startActive();
    expect(controller.getSnapshot().state).toBe("playing");
    expect(controller.hasActiveUtterance).toBe(true);

    synth.endActive();
    expect(controller.getSnapshot().state).toBe("idle");
    expect(controller.getSnapshot().activeId).toBeNull();
    expect(controller.hasActiveUtterance).toBe(false);
    expect(states).toEqual(["idle", "loading", "playing", "idle"]);
  });

  it("only ever lets one response play: a new play() cancels the previous one", async () => {
    const { synth, controller } = make();

    await controller.play("a", "First response.", "en-IN");
    synth.startActive();
    const first = synth.spoken[0];

    await controller.play("b", "Second response.", "en-IN");
    expect(synth.cancelCount).toBeGreaterThan(0);
    expect(controller.getSnapshot().activeId).toBe("b");
    expect(selectPlayback(controller.getSnapshot(), "a").state).toBe("idle");
    expect(selectPlayback(controller.getSnapshot(), "b").state).toBe("loading");

    // Late events from the superseded utterance must not change anything.
    first.onend?.();
    first.onerror?.({ error: "synthesis-failed" });
    expect(controller.getSnapshot().activeId).toBe("b");
    expect(controller.getSnapshot().state).not.toBe("error");
    expect(synth.spoken).toHaveLength(2); // `first.onend` did not queue a next chunk
  });

  it("pauses and resumes only the response that owns the audio", async () => {
    const { synth, controller } = make();
    await controller.play("a", "One sentence.", "en-IN");
    synth.startActive();

    controller.pause("someone-else");
    expect(synth.pauseCount).toBe(0);
    expect(controller.getSnapshot().state).toBe("playing");

    controller.pause("a");
    expect(synth.pauseCount).toBe(1);
    expect(controller.getSnapshot().state).toBe("paused");

    controller.resume("someone-else");
    expect(synth.resumeCount).toBe(0);

    controller.resume("a");
    expect(synth.resumeCount).toBe(1);
    expect(controller.getSnapshot().state).toBe("playing");
  });

  it("stop(id) only stops the owner; stop() stops everything", async () => {
    const { synth, controller } = make();
    await controller.play("a", "One sentence.", "en-IN");
    synth.startActive();

    const cancelsBefore = synth.cancelCount;
    controller.stop("not-the-owner"); // e.g. another response unmounting
    expect(synth.cancelCount).toBe(cancelsBefore);
    expect(controller.getSnapshot().activeId).toBe("a");

    controller.stop("a");
    expect(controller.getSnapshot().state).toBe("idle");
    expect(controller.getSnapshot().activeId).toBeNull();

    await controller.play("b", "Another one.", "en-IN");
    controller.stop(); // new prompt submitted / page hidden
    expect(controller.getSnapshot().activeId).toBeNull();
    expect(controller.hasActiveUtterance).toBe(false);
  });

  it("reports voice-unavailable (and stays silent) when no installed voice speaks the language", async () => {
    const { synth, controller } = make([EN]);
    await controller.play("a", "నమస్కారం.", "te-IN");

    expect(synth.spoken).toHaveLength(0);
    const view = selectPlayback(controller.getSnapshot(), "a");
    expect(view.state).toBe("error");
    expect(view.error).toBe("voice-unavailable");
  });

  it("falls back to a same-language voice when the exact locale is missing", async () => {
    const { synth, controller } = make([{ lang: "hi", name: "Generic Hindi" }]);
    await controller.play("a", "नमस्ते।", "hi-IN");
    expect(synth.spoken[0].voice?.name).toBe("Generic Hindi");
  });

  it("uses the engine default when the voice list never loads (some mobile browsers)", async () => {
    const { synth, controller } = make([]);
    await controller.play("a", "Hello there.", "en-IN");

    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].voice).toBeNull();
    expect(synth.spoken[0].lang).toBe("en-IN");
  });

  it("waits for voiceschanged instead of failing while voices load", async () => {
    const { synth, controller } = make([], { voiceWaitMs: 500 });
    const pending = controller.play("a", "नमस्ते।", "hi-IN");
    synth.emitVoicesChanged([EN, HI]);
    await pending;

    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].voice).toBe(HI);
  });

  it("drops a play() that was superseded while voices were still loading", async () => {
    const { synth, controller } = make([]);
    const a = controller.play("a", "First.", "en-IN");
    const b = controller.play("b", "Second.", "en-IN");
    await Promise.all([a, b]);

    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].text).toBe("Second.");
    expect(controller.getSnapshot().activeId).toBe("b");
  });

  it("speaks long text as sequential chunks and returns to idle after the last", async () => {
    const { synth, controller } = make([EN], { maxChunkChars: 20 });
    await controller.play("a", "First sentence here. Second sentence here. Third one.", "en-IN");

    expect(synth.spoken).toHaveLength(1);
    synth.startActive();
    synth.endActive();
    expect(synth.spoken).toHaveLength(2);
    expect(controller.getSnapshot().state).toBe("playing");
    synth.endActive();
    expect(synth.spoken).toHaveLength(3);
    synth.endActive();
    expect(controller.getSnapshot().state).toBe("idle");
  });

  it("ignores interruption errors but reports real engine failures", async () => {
    const { synth, controller } = make();
    await controller.play("a", "Some answer.", "en-IN");
    synth.startActive();

    synth.failActive("interrupted");
    synth.failActive("canceled");
    expect(controller.getSnapshot().state).toBe("playing");

    synth.failActive("synthesis-failed");
    const view = selectPlayback(controller.getSnapshot(), "a");
    expect(view.state).toBe("error");
    expect(view.error).toBe("engine-error");
  });

  it("recovers from an error on the next play()", async () => {
    const { synth, controller } = make([EN]);
    await controller.play("a", "नमस्ते।", "hi-IN");
    expect(selectPlayback(controller.getSnapshot(), "a").state).toBe("error");

    synth.voices = [EN, HI];
    await controller.play("a", "नमस्ते।", "hi-IN");
    expect(selectPlayback(controller.getSnapshot(), "a").error).toBeNull();
    expect(synth.spoken).toHaveLength(1);
  });

  it("reports empty-text instead of speaking nothing", async () => {
    const { synth, controller } = make();
    await controller.play("a", "  ```code only```  ", "en-IN");
    expect(synth.spoken).toHaveLength(0);
    expect(selectPlayback(controller.getSnapshot(), "a").error).toBe("empty-text");
  });

  it("dispose stops playback and drops subscribers", async () => {
    const { synth, controller } = make();
    let notified = 0;
    controller.subscribe(() => (notified += 1));
    await controller.play("a", "Hello there.", "en-IN");
    synth.startActive();

    controller.dispose();
    expect(controller.getSnapshot().activeId).toBeNull();
    const after = notified;
    await controller.play("b", "Again.", "en-IN");
    expect(notified).toBe(after);
  });
});

describe("selectPlayback", () => {
  it("shows other responses as idle while one is playing", async () => {
    const { synth, controller } = make();
    await controller.play("a", "Hello there.", "en-IN");
    synth.startActive();
    const snapshot = controller.getSnapshot();

    expect(selectPlayback(snapshot, "a").state).toBe("playing");
    expect(selectPlayback(snapshot, "b").state).toBe("idle");
    expect(selectPlayback(snapshot, "b").error).toBeNull();
  });
});

describe("prepareSpeechText", () => {
  it("strips markdown, code and URLs", () => {
    expect(
      prepareSpeechText("## Tip\n**Use** [neem oil](https://x.io/a) see https://y.io\n```js\nx=1\n```")
    ).toBe("Tip Use neem oil see");
  });
});

describe("splitIntoChunks", () => {
  it("keeps sentences intact and respects the max length", () => {
    const chunks = splitIntoChunks("One two three. Four five six. Seven eight.", 20);
    expect(chunks).toEqual(["One two three.", "Four five six.", "Seven eight."]);
  });

  it("splits on the Devanagari danda", () => {
    // Each sentence is 11 code points; both together (23) exceed the limit of 20.
    expect(splitIntoChunks("पहला वाक्य। दूसरा वाक्य।", 20)).toEqual(["पहला वाक्य।", "दूसरा वाक्य।"]);
  });

  it("breaks an over-long sentence on word boundaries", () => {
    const chunks = splitIntoChunks("aaa bbb ccc ddd eee", 8);
    expect(chunks).toEqual(["aaa bbb", "ccc ddd", "eee"]);
  });
});

describe("pickVoice", () => {
  it("prefers the exact locale, then the base language, else null", () => {
    const voices = [{ lang: "en-US", name: "US" }, { lang: "hi_IN", name: "HI" }, { lang: "te", name: "TE" }];
    expect(pickVoice(voices, "hi-IN")?.name).toBe("HI");
    expect(pickVoice(voices, "te-IN")?.name).toBe("TE");
    expect(pickVoice(voices, "en-IN")?.name).toBe("US");
    expect(pickVoice(voices, "ta-IN")).toBeNull();
  });
});
