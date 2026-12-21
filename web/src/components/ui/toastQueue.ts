// The toast queue (console#129): what is showing and when each one goes,
// kept apart from the DOM so it can be tested with fake timers. A toast
// reports something the browser did (a copy, a failure to copy); it never
// stands in for a service's confirmation, which still arrives on the stream.

export type ToastType = "info" | "warn" | "error" | "success";

export interface ToastInput {
  type: ToastType;
  message: string;
  // Milliseconds until it goes on its own; DEFAULT_DURATION when left out.
  // Infinity keeps it until it is dismissed; 0 or less (or NaN) means it
  // goes at once.
  duration?: number;
}

export interface Toast {
  id: number;
  type: ToastType;
  message: string;
  // Time left on its clock as of `since`.
  remaining: number;
  // When its clock last started running; null while paused (hovered or
  // focused).
  since: number | null;
}

export const DEFAULT_DURATION = 4000;
// At most this many show at once; a newer one pushes the oldest out.
export const MAX_TOASTS = 3;

export type ToastAction =
  | { kind: "add"; id: number; input: ToastInput; now: number }
  | { kind: "dismiss"; id: number }
  | { kind: "pause"; id: number; now: number }
  | { kind: "resume"; id: number; now: number }
  | { kind: "expire"; now: number };

// When a running toast is due to go; Infinity while it is paused.
export function deadline(t: Toast): number {
  return t.since === null ? Infinity : t.since + t.remaining;
}

// The queue, oldest first: it renders top to bottom, newest at the bottom.
export function toastReducer(state: readonly Toast[], action: ToastAction): readonly Toast[] {
  switch (action.kind) {
    case "add": {
      const { type, message, duration = DEFAULT_DURATION } = action.input;
      const next = [...state, { id: action.id, type, message, remaining: duration, since: action.now }];
      return next.slice(-MAX_TOASTS);
    }
    case "dismiss":
      return same(state, state.filter((t) => t.id !== action.id));
    case "pause":
      return same(state, state.map((t) =>
        t.id === action.id && t.since !== null ? { ...t, remaining: Math.max(0, deadline(t) - action.now), since: null } : t,
      ));
    case "resume":
      return same(state, state.map((t) => (t.id === action.id && t.since === null ? { ...t, since: action.now } : t)));
    case "expire":
      return same(state, state.filter((t) => deadline(t) > action.now));
  }
}

// `prev` itself when `next` holds the same toasts, so a no-op wakes no one.
function same(prev: readonly Toast[], next: readonly Toast[]): readonly Toast[] {
  return next.length === prev.length && next.every((t, i) => t === prev[i]) ? prev : next;
}

// The queue with its one timer: set for the earliest running deadline and
// reset on every change, so each toast goes when its own clock runs out.
// The provider subscribes to it with useSyncExternalStore.
export interface Toaster {
  toasts(): readonly Toast[];
  subscribe(listener: () => void): () => void;
  show(input: ToastInput): number;
  dismiss(id: number): void;
  pause(id: number): void;
  resume(id: number): void;
  // Sets the timer for what is showing; for mount.
  start(): void;
  // Clears the timer; for unmount.
  stop(): void;
}

export function createToaster(): Toaster {
  let state: readonly Toast[] = [];
  let nextId = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    const due = Math.min(...state.map(deadline));
    if (due === Infinity) return;
    timer = setTimeout(() => dispatch({ kind: "expire", now: Date.now() }), Math.max(0, due - Date.now()));
  };
  const dispatch = (action: ToastAction) => {
    const next = toastReducer(state, action);
    if (next !== state) {
      state = next;
      listeners.forEach((l) => l());
    }
    schedule();
  };

  return {
    toasts: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show(input) {
      const id = nextId++;
      dispatch({ kind: "add", id, input, now: Date.now() });
      return id;
    },
    dismiss: (id) => dispatch({ kind: "dismiss", id }),
    pause: (id) => dispatch({ kind: "pause", id, now: Date.now() }),
    resume: (id) => dispatch({ kind: "resume", id, now: Date.now() }),
    start: schedule,
    stop() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
