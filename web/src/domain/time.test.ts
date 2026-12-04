import { describe, expect, it } from "vitest";
import { timeAgo } from "./time";

const now = Date.UTC(2026, 11, 4, 12, 0, 0);
const min = 60_000;

describe("timeAgo", () => {
  it("says just now under a minute", () => {
    expect(timeAgo(now - 30_000, now)).toBe("just now");
  });

  it("counts minutes, hours and days", () => {
    expect(timeAgo(now - 5 * min, now)).toBe("5 minutes ago");
    expect(timeAgo(now - 3 * 60 * min, now)).toBe("3 hours ago");
    expect(timeAgo(now - 24 * 60 * min, now)).toBe("yesterday");
    expect(timeAgo(now - 3 * 24 * 60 * min, now)).toBe("3 days ago");
  });

  it("gives the date past a month", () => {
    expect(timeAgo(Date.UTC(2026, 9, 14, 12), now)).toBe("Oct 14, 2026");
  });
});
