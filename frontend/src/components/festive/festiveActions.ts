// Lets any part of the app say "this just happened" without knowing about the theme.
// Nothing listens outside the New Year theme, so calls then do nothing.

export type FestiveAction = "submit" | "accept" | "reject" | "modify" | "add" | "remove";

type Listener = (action: FestiveAction) => void;

const listeners = new Set<Listener>();

// Plays the festive animation for a finished action, if a festive theme is showing one.
export function celebrateAction(action: FestiveAction): void {
  listeners.forEach((listener) => listener(action));
}

// Subscribes to finished actions and returns a function that stops listening.
export function onFestiveAction(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const ACTION_BY_REVIEW_STATUS: Record<string, FestiveAction> = {
  accepted: "accept",
  rejected: "reject",
  modified: "modify",
};

// A review without a status is the author's first answer.
export function actionForReview(status: string | undefined): FestiveAction {
  return ACTION_BY_REVIEW_STATUS[status ?? ""] ?? "submit";
}
