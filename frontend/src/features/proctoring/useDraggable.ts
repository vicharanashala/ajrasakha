import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

const MARGIN = 8;

interface Position {
  left: number;
  top: number;
}

const clamp = (value: number, size: number, available: number) =>
  Math.max(MARGIN, Math.min(value, available - size - MARGIN));

/**
 * Lets a fixed-position element be dragged by a handle. It always stays fully on screen, also when it
 * grows or the window shrinks. Until it is first moved, its own CSS decides where it is.
 */
export function useDraggable<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const grabbed = useRef<{ x: number; y: number } | null>(null);
  const [position, setPosition] = useState<Position | null>(null);

  const keepOnScreen = useCallback(({ left, top }: Position): Position => {
    const { offsetWidth = 0, offsetHeight = 0 } = ref.current ?? {};
    return {
      left: clamp(left, offsetWidth, window.innerWidth),
      top: clamp(top, offsetHeight, window.innerHeight),
    };
  }, []);

  useLayoutEffect(() => {
    if (!ref.current) return;
    const adjust = () =>
      setPosition((current) => {
        if (!current) return current;
        const next = keepOnScreen(current);
        return next.left === current.left && next.top === current.top ? current : next;
      });
    const observer = new ResizeObserver(adjust);
    observer.observe(ref.current);
    window.addEventListener("resize", adjust);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", adjust);
    };
  }, [keepOnScreen]);

  const release = () => {
    grabbed.current = null;
  };

  return {
    ref,
    style: position ? { ...position, right: "auto", bottom: "auto" } : undefined,
    handleProps: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        const box = ref.current?.getBoundingClientRect();
        if (!box) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        grabbed.current = { x: event.clientX - box.left, y: event.clientY - box.top };
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        if (!grabbed.current) return;
        setPosition(
          keepOnScreen({
            left: event.clientX - grabbed.current.x,
            top: event.clientY - grabbed.current.y,
          }),
        );
      },
      onPointerUp: release,
      onPointerCancel: release,
    },
  };
}
