import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** Live, mirrored view of the expert's own camera. Only the preview is mirrored. */
export const CameraPreview = ({
  stream,
  className,
}: {
  stream: MediaStream | null;
  className?: string;
}) => {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      muted
      playsInline
      aria-label="Your camera preview"
      className={cn("-scale-x-100 rounded-md bg-black object-cover", className)}
    />
  );
};
