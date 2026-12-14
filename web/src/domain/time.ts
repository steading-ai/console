// google.protobuf.Timestamp is the wire's own time (ADR-003): a fixture
// builds it with fromMs, and a screen that wants milliseconds or a Date
// reads it back through toMs/toDate rather than a hand-rolled ISO string.
import { timestampDate, timestampFromMs, timestampMs, type Timestamp } from "@bufbuild/protobuf/wkt";

export const fromMs = (ms: number): Timestamp => timestampFromMs(ms);

export const toMs = (t: Timestamp | undefined): number => (t ? timestampMs(t) : 0);

export const toDate = (t: Timestamp | undefined): Date => (t ? timestampDate(t) : new Date(0));

const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

// How long ago `ms` was, as a person would say it: "just now", "5 minutes
// ago", "yesterday", "3 days ago". Past a month it gives the date instead,
// since "7 weeks ago" is harder to place than "Oct 14". `now` is passed in
// so the function stays pure and testable.
export function timeAgo(ms: number, now: number): string {
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "just now";
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour");
  if (abs < 30 * 86400) return relative.format(Math.round(seconds / 86400), "day");
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// The exact time, for a tooltip beside a timeAgo.
export function exactTime(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

// When a ULID was minted, from its first ten characters: 48 bits of
// milliseconds in Crockford base32. skift assigns a ULID to every comment
// and serves no creation time for it otherwise (console#113), so this is
// when the comment was written. 0 when the id isn't a ULID: not 26
// characters of the alphabet, or a first one past 7 (more than 48 bits).
const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function ulidMs(id: string): number {
  const up = id.toUpperCase();
  if (up.length !== 26 || [...up].some((ch) => !crockford.includes(ch)) || up[0] > "7") return 0;
  let ms = 0;
  for (const ch of up.slice(0, 10)) ms = ms * 32 + crockford.indexOf(ch);
  return ms;
}
