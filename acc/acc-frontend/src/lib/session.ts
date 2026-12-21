const ACC_SESSION_KEY = "acc_session_id";

export function getSessionId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(ACC_SESSION_KEY);
  } catch {
    return null;
  }
}

export function createNewSessionId(): string {
  const newId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(ACC_SESSION_KEY, newId);
    } catch {
      // ignore storage errors
    }
  }
  return newId;
}

export function getOrCreateSessionId(): string {
  return getSessionId() || createNewSessionId();
}

export function clearSessionId(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(ACC_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}
