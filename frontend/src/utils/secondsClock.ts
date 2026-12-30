const listeners = new Set<() => void>();
let timer: number | undefined;

// Calls the listener once a second. All subscribers share a single timer, which
// stops when the last one leaves.
export function subscribeToSeconds(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= window.setInterval(() => listeners.forEach((notify) => notify()), 1000);

  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearInterval(timer);
    timer = undefined;
  };
}
