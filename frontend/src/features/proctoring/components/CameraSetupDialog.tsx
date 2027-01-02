import { useCallback, useEffect, useState } from "react";
import { Camera, CheckCircle, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { countFaces, loadFaceDetector, openCamera } from "../camera";
import { useProctoringStore } from "../store";
import { CameraPreview } from "./CameraPreview";
import { LOCKED_DIALOG_PROPS, LeaveButton } from "./LockedDialog";

const FACE_POLL_MS = 1000;
const SLOW_DOWNLOAD_MS = 20_000;

export const CameraSetupDialog = () => {
  const finishSetup = useProctoringStore((s) => s.finishSetup);
  const required = useProctoringStore((s) => s.setupRequired);
  return finishSetup ? <SetupContent required={required} onFinish={finishSetup} /> : null;
};

const SetupContent = ({
  required,
  onFinish,
}: {
  /** True when the dialog cannot be closed without a working camera. */
  required: boolean;
  onFinish: NonNullable<ReturnType<typeof useProctoringStore.getState>["finishSetup"]>;
}) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const [faces, setFaces] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detector, setDetector] = useState<"loading" | "ready" | "failed">("loading");
  const [slow, setSlow] = useState(false);

  // Starts downloading while the person reads the notice, since the first download can be slow.
  const downloadDetector = useCallback(() => {
    setDetector("loading");
    loadFaceDetector().then(
      () => setDetector("ready"),
      (cause) => {
        console.warn("[proctoring] Face detector failed to load:", cause);
        setDetector("failed");
      },
    );
  }, []);
  useEffect(downloadDetector, [downloadDetector]);

  useEffect(() => {
    if (detector !== "loading") return;
    const timer = setTimeout(() => setSlow(true), SLOW_DOWNLOAD_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [detector]);

  const turnOn = async () => {
    setError(null);
    setFaces(null);
    setError(await openCamera());
  };

  // Check for a face about once a second until the person continues.
  useEffect(() => {
    if (camera !== "on" || detector !== "ready") return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      try {
        const count = await countFaces();
        if (stopped) return;
        if (count !== null) setFaces(count);
        timer = setTimeout(poll, FACE_POLL_MS);
      } catch (cause) {
        console.warn("[proctoring] Face detection failed:", cause);
        if (!stopped) setError("Face detection stopped working. Please reload the page.");
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [camera, detector]);

  return (
    <Dialog open onOpenChange={(open) => !open && !required && onFinish(null)}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        {...(required && LOCKED_DIALOG_PROPS)}
      >
        <DialogHeader>
          <DialogTitle>Set up your camera</DialogTitle>
          <DialogDescription>
            A camera is required for every account. It stays on while you work, and we check every few
            minutes whether someone is at the screen.
          </DialogDescription>
        </DialogHeader>

        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Images are checked on this device. They are not saved or sent anywhere.</li>
          <li>
            We save only the result: no one, one person, more than one person, or camera off. Each
            result is deleted after 30 days.
          </li>
          <li>
            We also save when monitoring starts and ends, your break times, and a note for the team if results look
            unusual.
          </li>
          <li>Press &quot;Step away&quot; to turn the camera off when you take a break.</li>
        </ul>

        {stream && <CameraPreview stream={stream} className="mx-auto h-52 max-w-full object-contain" />}

        <div role="status" className="text-sm">
          {error ? (
            <p className="flex items-start gap-2 text-red-600">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          ) : detector === "failed" ? (
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-start gap-2 text-red-600">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> Face detection could not be
                downloaded. Check your internet connection.
              </p>
              <Button size="sm" variant="outline" onClick={downloadDetector}>
                Try again
              </Button>
            </div>
          ) : camera === "on" && detector !== "ready" ? (
            <p className="flex items-start gap-2 text-muted-foreground">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
              {slow
                ? "Still downloading. Your connection to this site is slow, so please keep this window open."
                : "Downloading face detection. This is only slow the first time."}
            </p>
          ) : camera === "on" && faces === null ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Looking for your face...
            </p>
          ) : camera === "on" && faces === 1 ? (
            <p className="flex items-center gap-2 text-green-600">
              <CheckCircle className="h-4 w-4" /> Face detected. You are ready.
            </p>
          ) : camera === "on" ? (
            <p className="flex items-center gap-2 text-amber-600">
              <TriangleAlert className="h-4 w-4" />
              {faces === 0
                ? "We can't see your face. Adjust your camera or lighting."
                : "More than one person is visible. You can continue, but only you should be in view."}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          {required && <LeaveButton />}
          {camera === "on" ? (
            <Button disabled={!faces} onClick={() => onFinish({ camera: "on" })}>
              Continue
            </Button>
          ) : (
            <Button disabled={camera === "starting"} onClick={turnOn}>
              <Camera className="h-4 w-4" /> I agree, turn on camera
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
