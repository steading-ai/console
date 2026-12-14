import { describe, expect, it } from "vitest";
import { timeAgo, ulidMs } from "./time";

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

describe("ulidMs", () => {
  it("reads the time a ULID was minted", () => {
    // 01ARYZ6S41 is 1469918176385 ms (the ulid library's decodeTime example).
    expect(ulidMs("01ARYZ6S41TSV4RRFFQ69G5FAV")).toBe(1469918176385);
    expect(ulidMs("01aryz6s41tsv4rrffq69g5fav")).toBe(1469918176385);
  });

  it("is 0 for anything that isn't a ULID", () => {
    expect(ulidMs("")).toBe(0);
    expect(ulidMs("not-a-ulid")).toBe(0);
    expect(ulidMs("01ARZ3NDEKTSV4RRFFQ69G5FAU")).toBe(0);
    expect(ulidMs("0IARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(0);
    // Every character is checked, past the time part too (U is not in the alphabet).
    expect(ulidMs("01ARYZ6S41TSV4RRFFQ69G5FAT")).toBe(1469918176385);
    expect(ulidMs("01ARYZ6S41TSV4RRFFQ69G5FA!")).toBe(0);
    // A first character past 7 is more than 48 bits.
    expect(ulidMs("81ARYZ6S41TSV4RRFFQ69G5FAV")).toBe(0);
    expect(ulidMs("7ZZZZZZZZZZZZZZZZZZZZZZZZZ")).toBe(2 ** 48 - 1);
  });
});
