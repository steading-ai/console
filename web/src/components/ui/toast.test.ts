import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createToaster, DEFAULT_DURATION, toastReducer, type Toast, type ToastInput } from "./toastQueue";

const add = (state: readonly Toast[], id: number, input: ToastInput, now = 0) => toastReducer(state, { kind: "add", id, input, now });

describe("toastReducer", () => {
  it("keeps the newest three when a fourth arrives, oldest first", () => {
    let state: readonly Toast[] = [];
    for (const id of [1, 2, 3, 4]) state = add(state, id, { type: "info", message: `m${id}` });
    expect(state.map((t) => t.id)).toEqual([2, 3, 4]);
  });

  it("dismiss removes the toast with that id and no other", () => {
    let state: readonly Toast[] = [];
    for (const id of [1, 2, 3]) state = add(state, id, { type: "info", message: `m${id}` });
    state = toastReducer(state, { kind: "dismiss", id: 2 });
    expect(state.map((t) => t.id)).toEqual([1, 3]);
  });

  it("uses the default duration unless the toast names one", () => {
    const state = add(add([], 1, { type: "info", message: "a" }), 2, { type: "info", message: "b", duration: 900 });
    expect(state.map((t) => t.remaining)).toEqual([DEFAULT_DURATION, 900]);
  });

  it("pausing keeps the time left; resuming starts the clock from then", () => {
    let state = add([], 1, { type: "info", message: "a", duration: 1000 }, 0);
    state = toastReducer(state, { kind: "pause", id: 1, now: 300 });
    expect(state[0]).toMatchObject({ remaining: 700, since: null });
    expect(toastReducer(state, { kind: "expire", now: 1_000_000 })).toBe(state);
    state = toastReducer(state, { kind: "resume", id: 1, now: 5000 });
    expect(toastReducer(state, { kind: "expire", now: 5699 })).toHaveLength(1);
    expect(toastReducer(state, { kind: "expire", now: 5700 })).toHaveLength(0);
  });

  it("returns the same state for an action that changes nothing", () => {
    const state = add([], 1, { type: "info", message: "a" });
    expect(toastReducer(state, { kind: "resume", id: 1, now: 10 })).toBe(state);
    expect(toastReducer(state, { kind: "dismiss", id: 9 })).toBe(state);
    expect(toastReducer(state, { kind: "expire", now: 10 })).toBe(state);
  });
});

describe("createToaster", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // Scenario: A toast clears itself
  it("a success toast with the default duration is gone after 4 seconds, and not before", () => {
    const toaster = createToaster();
    toaster.show({ type: "success", message: "Copied" });
    vi.advanceTimersByTime(DEFAULT_DURATION - 1);
    expect(toaster.toasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(toaster.toasts()).toHaveLength(0);
  });

  it("each toast goes on its own duration", () => {
    const toaster = createToaster();
    const long = toaster.show({ type: "info", message: "long", duration: 3000 });
    toaster.show({ type: "info", message: "short", duration: 1000 });
    vi.advanceTimersByTime(1000);
    expect(toaster.toasts().map((t) => t.id)).toEqual([long]);
    vi.advanceTimersByTime(2000);
    expect(toaster.toasts()).toHaveLength(0);
  });

  it("a paused toast does not expire, and goes once resumed for the time it had left", () => {
    const toaster = createToaster();
    const id = toaster.show({ type: "info", message: "held", duration: 1000 });
    vi.advanceTimersByTime(400);
    toaster.pause(id);
    vi.advanceTimersByTime(60_000);
    expect(toaster.toasts()).toHaveLength(1);
    toaster.resume(id);
    vi.advanceTimersByTime(599);
    expect(toaster.toasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(toaster.toasts()).toHaveLength(0);
  });

  // Scenario: Closing a toast early
  it("dismiss removes a toast at once and tells subscribers", () => {
    const toaster = createToaster();
    const listener = vi.fn();
    toaster.subscribe(listener);
    const id = toaster.show({ type: "warn", message: "x" });
    listener.mockClear();
    toaster.dismiss(id);
    expect(toaster.toasts()).toHaveLength(0);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("stop clears the pending timer", () => {
    const toaster = createToaster();
    toaster.show({ type: "info", message: "a" });
    toaster.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
