import { beforeEach, describe, expect, it } from "vitest";
import {
  mapRecognitionError,
  SpeechRecognitionService,
  type RecognitionServiceOptions,
} from "./speechRecognitionService";
import { FakeRecognition } from "./testFakes";

const make = (options: RecognitionServiceOptions = {}) =>
  new SpeechRecognitionService({ ctor: FakeRecognition, ...options });

describe("SpeechRecognitionService", () => {
  beforeEach(() => FakeRecognition.reset());

  it("is unsupported (and inert) when the browser has no engine", () => {
    const service = new SpeechRecognitionService({ ctor: null });
    const heard: string[] = [];
    expect(service.isSupported).toBe(false);
    expect(service.getSnapshot().state).toBe("unsupported");

    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    service.stop();
    service.cancel();

    expect(service.getSnapshot().state).toBe("unsupported");
    expect(heard).toEqual([]);
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it("walks idle → listening → processing → idle and delivers the transcript once", () => {
    const service = make();
    const heard: string[] = [];
    const states: string[] = [service.getSnapshot().state];
    service.subscribe(() => states.push(service.getSnapshot().state));

    service.start({ lang: "hi-IN", onTranscript: (t) => heard.push(t) });
    const rec = FakeRecognition.last;
    expect(rec.started).toBe(true);
    expect(rec.lang).toBe("hi-IN");
    expect(rec.interimResults).toBe(true);

    rec.emitResult([{ text: "how do I treat", isFinal: true }]);
    rec.emitResult(
      [
        { text: "how do I treat", isFinal: true },
        { text: "leaf curl", isFinal: true },
      ],
      1
    );

    service.stop();
    expect(rec.stopped).toBe(true);
    expect(service.getSnapshot().state).toBe("processing");
    expect(heard).toEqual([]); // not delivered until the engine finishes

    rec.emitEnd();
    expect(heard).toEqual(["how do I treat leaf curl"]);
    expect(service.getSnapshot().state).toBe("idle");
    expect(states).toEqual(["idle", "listening", "processing", "idle"]);
  });

  it("exposes interim text while listening and clears it afterwards", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    FakeRecognition.last.emitResult([{ text: "wheat rust", isFinal: false }]);
    expect(service.getSnapshot().interimTranscript).toBe("wheat rust");

    FakeRecognition.last.emitResult([{ text: "wheat rust symptoms", isFinal: true }]);
    service.stop();
    FakeRecognition.last.emitEnd();
    expect(service.getSnapshot().interimTranscript).toBe("");
  });

  it("cancel discards everything, aborts the engine and ignores late events", () => {
    const service = make();
    const heard: string[] = [];
    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    const rec = FakeRecognition.last;
    rec.emitResult([{ text: "some words", isFinal: true }]);

    service.cancel();
    expect(rec.aborted).toBe(true);
    expect(service.getSnapshot().state).toBe("idle");

    // The abort fires error + end on real engines; they must not resurrect state.
    rec.emitError("aborted");
    rec.emitResult([{ text: "ghost", isFinal: true }]);
    rec.emitEnd();
    expect(heard).toEqual([]);
    expect(service.getSnapshot().state).toBe("idle");
  });

  it("reports no-speech when nothing usable was heard", () => {
    const service = make();
    const heard: string[] = [];
    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    FakeRecognition.last.emitError("no-speech");
    FakeRecognition.last.emitEnd();

    expect(service.getSnapshot().state).toBe("error");
    expect(service.getSnapshot().error).toBe("no-speech");
    expect(heard).toEqual([]);
  });

  it("reports empty speech as no-speech even without an engine error", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    service.stop();
    FakeRecognition.last.emitEnd();
    expect(service.getSnapshot().error).toBe("no-speech");
  });

  it("maps permission denial", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    FakeRecognition.last.emitError("not-allowed");
    FakeRecognition.last.emitEnd();
    expect(service.getSnapshot().state).toBe("error");
    expect(service.getSnapshot().error).toBe("permission-denied");
  });

  it("keeps a partial transcript even if the engine errored afterwards", () => {
    const service = make();
    const heard: string[] = [];
    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    FakeRecognition.last.emitResult([{ text: "partial answer", isFinal: true }]);
    FakeRecognition.last.emitError("network");
    FakeRecognition.last.emitEnd();

    expect(heard).toEqual(["partial answer"]);
    expect(service.getSnapshot().state).toBe("idle");
  });

  it("falls back to interim text when the engine never finalises", () => {
    const service = make();
    const heard: string[] = [];
    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    FakeRecognition.last.emitResult([{ text: "only interim", isFinal: false }]);
    service.stop();
    FakeRecognition.last.emitEnd();
    expect(heard).toEqual(["only interim"]);
  });

  it("does not hang in processing if the engine never fires end after stop", async () => {
    const service = make({ stopTimeoutMs: 10 });
    const heard: string[] = [];
    service.start({ lang: "en-IN", onTranscript: (t) => heard.push(t) });
    FakeRecognition.last.emitResult([{ text: "done talking", isFinal: true }]);
    service.stop();
    expect(service.getSnapshot().state).toBe("processing");

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(service.getSnapshot().state).toBe("idle");
    expect(heard).toEqual(["done talking"]);
  });

  it("surfaces start-failed when the engine throws on start()", () => {
    const service = make();
    FakeRecognition.startShouldThrow = true;
    service.start({ lang: "en-IN", onTranscript: () => {} });
    expect(service.getSnapshot().state).toBe("error");
    expect(service.getSnapshot().error).toBe("start-failed");

    // ...and is recoverable.
    FakeRecognition.startShouldThrow = false;
    service.start({ lang: "en-IN", onTranscript: () => {} });
    expect(service.getSnapshot().state).toBe("listening");
  });

  it("ignores a second start() while a session is active", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    service.start({ lang: "en-IN", onTranscript: () => {} });
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("ignores events from a cancelled session once a new one has started", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    const first = FakeRecognition.last;
    service.cancel();

    service.start({ lang: "en-IN", onTranscript: () => {} });
    expect(FakeRecognition.instances).toHaveLength(2);

    first.emitEnd(); // stale
    expect(service.getSnapshot().state).toBe("listening");
  });

  it("clearError returns an error state to idle", () => {
    const service = make();
    service.start({ lang: "en-IN", onTranscript: () => {} });
    FakeRecognition.last.emitError("audio-capture");
    FakeRecognition.last.emitEnd();
    expect(service.getSnapshot().error).toBe("no-microphone");

    service.clearError();
    expect(service.getSnapshot().state).toBe("idle");
    expect(service.getSnapshot().error).toBeNull();
  });

  it("keeps the snapshot reference stable when nothing changed", () => {
    const service = make();
    const before = service.getSnapshot();
    service.clearError();
    service.cancel();
    expect(service.getSnapshot()).toBe(before);
  });

  it("dispose releases the microphone and drops subscribers", () => {
    const service = make();
    let notified = 0;
    service.subscribe(() => (notified += 1));
    service.start({ lang: "en-IN", onTranscript: () => {} });
    const rec = FakeRecognition.last;
    const beforeDispose = notified;

    service.dispose();
    expect(rec.aborted).toBe(true);
    // The idle transition happened before listeners were cleared; nothing after.
    service.start({ lang: "en-IN", onTranscript: () => {} });
    expect(notified).toBe(beforeDispose + 1);
  });
});

describe("mapRecognitionError", () => {
  it("maps engine error strings and ignores our own aborts", () => {
    expect(mapRecognitionError("not-allowed")).toBe("permission-denied");
    expect(mapRecognitionError("service-not-allowed")).toBe("permission-denied");
    expect(mapRecognitionError("network")).toBe("network");
    expect(mapRecognitionError("language-not-supported")).toBe("language-not-supported");
    expect(mapRecognitionError("something-new")).toBe("unknown");
    expect(mapRecognitionError("aborted")).toBeNull();
  });
});
