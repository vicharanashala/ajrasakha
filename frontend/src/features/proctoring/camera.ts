import type { FaceDetector } from "@mediapipe/tasks-vision";
// The package does not export its wasm files, so they are imported by path. Vite then serves them
// from our own origin instead of a CDN.
import wasmLoaderPath from "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url";
import wasmBinaryPath from "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url";
import { useProctoringStore } from "./store";

const MODEL_PATH = "/models/blaze_face_short_range.tflite";

let detector: Promise<FaceDetector> | null = null;
let video: HTMLVideoElement | null = null;
let lastFrameTime = -1;
// Increases on every open and close, so a slow permission prompt cannot switch the camera on
// after the expert has already checked out or gone on a break.
let generation = 0;

const stop = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

function describeCameraError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") {
    return "Camera access is blocked. Allow the camera for this site in your browser settings, then try again.";
  }
  if (name === "NotFoundError") return "No camera was found on this device.";
  if (name === "NotReadableError") return "Another app may be using your camera. Close it and try again.";
  return "The camera could not be started.";
}

/** Turns the camera on. Returns a message for the expert when it fails, otherwise null. */
export async function openCamera(): Promise<string | null> {
  const attempt = ++generation;
  const previous = useProctoringStore.getState().stream;
  if (previous) stop(previous);
  useProctoringStore.setState({ camera: "starting", stream: null });
  let stream: MediaStream | null = null;
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access needs a modern browser and an HTTPS page");
    }
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });
    if (attempt !== generation) {
      stop(stream);
      return null;
    }
    const element = document.createElement("video");
    element.muted = true;
    element.playsInline = true;
    element.srcObject = stream;
    await element.play();
    if (attempt !== generation) {
      stop(stream);
      return null;
    }
    // Fires when the camera is unplugged or access is removed, not when we stop it ourselves.
    stream.getVideoTracks()[0].addEventListener("ended", () => {
      if (attempt === generation) useProctoringStore.setState({ camera: "lost", stream: null });
    });
    video = element;
    lastFrameTime = -1;
    useProctoringStore.setState({ camera: "on", stream });
    return null;
  } catch (error) {
    if (stream) stop(stream);
    if (attempt !== generation) return null;
    console.warn("[proctoring] Camera failed to start:", error);
    useProctoringStore.setState({ camera: "lost", stream: null });
    return describeCameraError(error);
  }
}

export function closeCamera(): void {
  generation++;
  const { stream } = useProctoringStore.getState();
  if (stream) stop(stream);
  video = null;
  useProctoringStore.setState({ camera: "off", stream: null, missedChecks: 0 });
}

/** Loads the face detector on first use, so people who are not monitored never download it. */
export function loadFaceDetector(): Promise<FaceDetector> {
  detector ??= import("@mediapipe/tasks-vision")
    .then(({ FaceDetector }) =>
      FaceDetector.createFromOptions(
        { wasmLoaderPath, wasmBinaryPath },
        {
          baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
          runningMode: "IMAGE",
        },
      ),
    )
    .catch((error) => {
      detector = null; // allow a retry
      throw error;
    });
  return detector;
}

/**
 * Counts faces in the current camera image. Returns null when there is no new image to judge, for
 * example when the browser paused the video in a background tab. That must not count as absence.
 */
export async function countFaces(): Promise<number | null> {
  const faceDetector = await loadFaceDetector();
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
  if (video.currentTime === lastFrameTime) return null;
  lastFrameTime = video.currentTime;
  return faceDetector.detect(video).detections.length;
}

/** The current camera image as a base64 JPEG, or undefined when there is none. */
export function takePhoto(): string | undefined {
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = Math.round((640 * video.videoHeight) / video.videoWidth);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7).split(",")[1] || undefined;
}
