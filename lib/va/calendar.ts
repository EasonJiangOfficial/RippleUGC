/**
 * lib/va/calendar.ts — RFC 5545 iCalendar builder for the VA warmup feed
 * (ultra-workflow-v2.md §4b, Increment 7).
 *
 * `buildWarmupIcs` is the top-level entry: given a `vaUserId` it resolves the
 * VA's assignment scope (session-less), loads the rolling window of warmup tasks
 * (the SAME money-free read the runsheet uses), groups them per scheduled post
 * into ONE contiguous busy block spanning [PRE.windowStart, POST.windowEnd], and
 * emits a valid `VCALENDAR`. Returns `null` when the user is not a VA (the route
 * maps that to a 404 — no enumeration).
 *
 * MONEY-FREE by construction: every field comes from `RunsheetRow`, whose source
 * select never touches pay/CPM/follower/token/Stripe. No financial value can
 * appear in the feed.
 *
 * Correctness details that matter for real calendar clients:
 *   - CRLF line endings throughout (RFC 5545 §3.1).
 *   - Content lines folded at 75 OCTETS (not chars) with a leading space.
 *   - TEXT values escape `\`, `;`, `,` and newlines (RFC 5545 §3.3.11).
 *   - UTC timestamps in basic format `YYYYMMDDTHHMMSSZ`.
 *   - Stable per-post UID so a re-subscribe UPDATES rather than duplicates.
 */
import { resolveVaCreatorIds } from "@/lib/va/auth";
import {
  getVaWarmupEvents,
  DEFAULT_CALENDAR_DAYS,
  type RunsheetRow,
} from "@/lib/va/runsheet";
import { formatHandle } from "@/lib/platform-display";

/** iCalendar UID domain — pairs with the deterministic per-post id. */
const UID_DOMAIN = "rippleugc.com";
const PRODID = "-//RippleUGC//VA Warmup//EN";
const CALNAME = "RippleUGC Warmups";

/** Parameters for the top-level feed build. */
export interface BuildWarmupIcsParams {
  readonly vaUserId: string;
  /** Any instant inside the first local day of the window (default: now). */
  readonly from?: Date;
  /** Rolling window length in local days (default: 14). */
  readonly days?: number;
}

/** A single VA busy block (one scheduled post's whole warmup). */
interface WarmupEvent {
  readonly uid: string;
  readonly start: Date;
  readonly end: Date;
  readonly summary: string;
  readonly description: string;
}

/**
 * Escape a value for an iCalendar TEXT property (RFC 5545 §3.3.11). Backslash
 * MUST be escaped first so it does not double-escape the sequences below.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Fold a single content line at 75 OCTETS per RFC 5545 §3.1: continuation lines
 * begin with a single space. Folding is byte-aware (a multi-byte UTF-8 char is
 * never split across a fold). Returns CRLF-joined output.
 */
export function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;

  const parts: string[] = [];
  let sliceStart = 0;
  // First line budget 75 octets; each continuation budget 74 (the leading space
  // counts toward the 75-octet limit).
  let budget = 75;
  let count = 0;
  let i = 0;
  while (i < bytes.length) {
    // Advance to a full UTF-8 code point boundary (continuation bytes are 10xxxxxx).
    let charLen = 1;
    while (i + charLen < bytes.length && (bytes[i + charLen] & 0xc0) === 0x80) {
      charLen += 1;
    }
    if (count + charLen > budget) {
      parts.push(bytes.subarray(sliceStart, i).toString("utf8"));
      sliceStart = i;
      budget = 74;
      count = 0;
    }
    count += charLen;
    i += charLen;
  }
  parts.push(bytes.subarray(sliceStart).toString("utf8"));
  return parts.join("\r\n ");
}

/** Format a Date/ISO string as a UTC iCalendar timestamp `YYYYMMDDTHHMMSSZ`. */
export function formatIcsUtc(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  const p = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}

/** The one-line VA instruction rendered into DESCRIPTION (no money fields). */
function describe(row: RunsheetRow): string {
  const handles =
    row.platformHandles.length > 0
      ? row.platformHandles
          .map(
            (h) => `${h.platform === "INSTAGRAM" ? "IG" : "TikTok"} ${formatHandle(h.handle)}`,
          )
          .join(" + ")
      : "the assigned tabs";
  const parts = [`Open Chrome profile ${row.chromeProfileName}`];
  if (row.vpnRegion) parts.push(`VPN ${row.vpnRegion}`);
  parts.push(`scroll ${handles} together ~5 min`);
  return parts.join(", ");
}

/**
 * Group runsheet rows into ONE busy block per scheduled post: DTSTART = the
 * earliest window start (the PRE), DTEND = the latest window end (the POST).
 * Rows in a group share creator/campaign/profile/handles (same post), so the
 * SUMMARY/DESCRIPTION are taken from the group's first row. Deterministic UID
 * per post → re-subscribe updates, never duplicates.
 */
function groupIntoEvents(rows: readonly RunsheetRow[]): WarmupEvent[] {
  const byPost = new Map<string, RunsheetRow[]>();
  for (const row of rows) {
    const existing = byPost.get(row.postId);
    if (existing) existing.push(row);
    else byPost.set(row.postId, [row]);
  }

  const events: WarmupEvent[] = [];
  for (const [postId, group] of byPost) {
    let start = new Date(group[0].windowStart);
    let end = new Date(group[0].windowEnd);
    for (const row of group) {
      const s = new Date(row.windowStart);
      const e = new Date(row.windowEnd);
      if (s < start) start = s;
      if (e > end) end = e;
    }
    const head = group[0];
    events.push({
      uid: `${postId}@${UID_DOMAIN}`,
      start,
      end,
      summary: `Warmup ${head.chromeProfileName}`,
      description: describe(head),
    });
  }

  // Chronological ordering keeps the feed stable across polls.
  events.sort((a, b) => a.start.getTime() - b.start.getTime());
  return events;
}

/** Build a single VEVENT block (array of raw, pre-fold content lines). */
function veventLines(event: WarmupEvent, dtstamp: string): string[] {
  return [
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${formatIcsUtc(event.start)}`,
    `DTEND:${formatIcsUtc(event.end)}`,
    `SUMMARY:${escapeIcsText(event.summary)}`,
    `DESCRIPTION:${escapeIcsText(event.description)}`,
    "END:VEVENT",
  ];
}

/** Assemble a full VCALENDAR string from grouped events. */
export function buildVcalendar(events: readonly WarmupEvent[]): string {
  const dtstamp = formatIcsUtc(new Date());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(CALNAME)}`,
  ];
  for (const event of events) lines.push(...veventLines(event, dtstamp));
  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

/**
 * Resolve → load → group → serialize. Returns the ICS string, or `null` when
 * `vaUserId` is not (or is no longer) a VA so the feed route can 404.
 */
export async function buildWarmupIcs(
  params: BuildWarmupIcsParams,
): Promise<string | null> {
  const scope = await resolveVaCreatorIds(params.vaUserId);
  if (!scope) return null;

  const rows = await getVaWarmupEvents(params.vaUserId, scope.creatorIds, {
    fromDate: params.from,
    days: params.days ?? DEFAULT_CALENDAR_DAYS,
  });

  return buildVcalendar(groupIntoEvents(rows));
}
