import { useEffect } from "react";

// useWhileShown starts a stream on mount and stops it on unmount, and also
// stops it while the tab is hidden, resuming from its cursor when it's
// shown again. In local mode the console is HTTP/1.1, where a browser
// opens six connections per host; every tab holding its streams open would
// leave the third tab nothing to load with. A hidden tab shows nothing, and
// resuming from the cursor misses nothing. (console#90: one stream per
// browser, shared across tabs.)
export function useWhileShown(engine: { start(): void; stop(): void }): void {
  useEffect(() => {
    const sync = () => (document.visibilityState === "hidden" ? engine.stop() : engine.start());
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      engine.stop();
    };
  }, [engine]);
}
