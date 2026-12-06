import { useEffect, useState } from "react";

// Per-device view preferences (ADR-005): how this device likes to see
// things, kept in local storage under `steading.*` keys. A preference
// never holds a fact from a service and never changes what a screen
// shows, only how it is laid out, so losing one is always safe: anything
// unreadable, of the wrong type, or behind unavailable storage falls back
// to the default and nothing else happens.

export type PrefValue = boolean | number | string | PrefValue[] | { [key: string]: PrefValue };

// The subset of the Web Storage API a preference needs, so the read and
// write rules can be tested without a browser.
export type PrefStorage = Pick<Storage, "getItem" | "setItem">;

// A stored value is used only if it is the same kind of thing as the
// default: a number where a number is expected, an array where an array is.
const kind = (v: unknown): string => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
const sameShape = (a: unknown, b: unknown): boolean => kind(a) === kind(b);

// The stored value for `key`, or `fallback` when there is none or it can't
// be used. Before preferences were JSON, booleans were stored as "1" and
// "0"; those still read as true and false so no one's sidebar resets.
export function readPref<T extends PrefValue>(storage: PrefStorage | undefined, key: string, fallback: T): T {
  try {
    const raw = storage?.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    if (typeof fallback === "boolean" && (raw === "1" || raw === "0")) return (raw === "1") as T;
    const parsed: unknown = JSON.parse(raw);
    return sameShape(fallback, parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writePref(storage: PrefStorage | undefined, key: string, value: PrefValue): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full, disabled or absent: the preference lasts this page only */
  }
}

// Local storage when the browser offers it; reading the global itself can
// throw (a sandboxed frame, storage disabled by policy).
function deviceStorage(): PrefStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

// A preference as React state: read once on mount, written on change.
export function usePref<T extends PrefValue>(key: `steading.${string}`, fallback: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => readPref(deviceStorage(), key, fallback));
  useEffect(() => writePref(deviceStorage(), key, value), [key, value]);
  return [value, setValue];
}
