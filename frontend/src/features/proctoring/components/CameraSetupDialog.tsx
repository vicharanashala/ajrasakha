import { useEffect, useState } from "react";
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
import { Input } from "@/components/atoms/input";
import { closeCamera, countFaces, loadFaceDetector, openCamera } from "../camera";
import { useProctoringStore } from "../store";
import { CameraPreview } from "./CameraPreview";

const FACE_POLL_MS = 1000;

export const CameraSetupDialog = () => {
  const finishSetup = useProctoringStore((s) => s.finishSetup);
  return finishSetup ? <SetupContent onFinish={finishSetup} /> : null;
};

const SetupContent = ({
  onFinish,
}: {
  onFinish: NonNullable<ReturnType<typeof useProctoringStore.getState>["finishSetup"]>;
}) => {
  const camera = useProctoringStore((s) => s.camera);
  const stream = useProctoringStore((s) => s.stream);
  const [faces, setFaces] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasProblem, setHasProblem] = useState(false);
  const [problem, setProblem] = useState("");

  const turnOn = async () => {
    setError(null);
    setFaces(null);
    setError(await openCamera());
  };

  // Check for a face about once a second until the expert continues.
  useEffect(() => {
    if (camera !== "on") return;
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
        if (!stopped) setError("Face detection could not be loaded. You can report a camera problem below.");
      }
    };
    loadFaceDetector().catch(() => undefined);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [camera]);

  const continueWithoutCamera = () => {
    closeCamera();
    onFinish({ camera: "unavailable", cameraIssue: problem.trim() });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onFinish(null)}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Set up your camera</DialogTitle>
          <DialogDescription>
            While you are checked in, your camera stays on and we check every few minutes whether
            someone is at the screen.
          </DialogDescription>
        </DialogHeader>

        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Images are checked on this device. They are not saved or sent anywhere.</li>
          <li>
            We save only the result: no one, one person, more than one person, or camera off. Each
            result is deleted after 30 days.
          </li>
          <li>
            We also save your check-in and break times, and a note for the team if results look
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
                : "More than one person is visible. Only you should be in view."}
            </p>
          ) : null}
        </div>

        {hasProblem && (
          <div className="space-y-2">
            <label htmlFor="camera-problem" className="text-sm font-medium">
              What is wrong with your camera?
            </label>
            <Input
              id="camera-problem"
              value={problem}
              maxLength={300}
              placeholder="For example, this computer has no camera"
              onChange={(event) => setProblem(event.target.value)}
            />
          </div>
        )}

        <DialogFooter>
          {hasProblem ? (
            <Button variant="outline" disabled={!problem.trim()} onClick={continueWithoutCamera}>
              Continue without camera
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setHasProblem(true)}>
              I have a camera problem
            </Button>
          )}
          {camera === "on" ? (
            <Button disabled={faces !== 1} onClick={() => onFinish({ camera: "on" })}>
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
