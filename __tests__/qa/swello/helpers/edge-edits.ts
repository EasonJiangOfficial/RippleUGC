/**
 * Fixtures for __tests__/qa/swello/edge-edits.db.test.ts (edge items K9, K11,
 * K18): wall-clock ET instants, an injected clock, and Swello's ~5-minute
 * GET /v1/posts cache. Everything else comes from ./boosted-lifecycle.
 */
import { vi } from "vitest";
import { M, SwelloSim, type SimCall } from "./boosted-lifecycle";

const etParts = (ms: number) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map(part => [part.type, part.value]));

/** Today's Eastern date, read once from the real clock (setClock moves Date). */
const TODAY = etParts(Date.now());

/** The instant that reads `hms` on the US Eastern wall clock, `days` after
 * today's Eastern date (EDT or EST, whichever applies that day). */
export function etAt(days: number, hms: string): Date {
  const today = TODAY;
  const day = new Date(Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day) + days)).toISOString().slice(0, 10);
  for (const offset of ["-04:00", "-05:00"]) {
    const at = new Date(`${day}T${hms}${offset}`);
    const parts = etParts(at.getTime());
    if (`${parts.hour}:${parts.minute}:${parts.second}` === hms) return at;
  }
  throw Error(`no ET instant for ${day} ${hms}`);
}

/** Put the clock at `at` (Date only; Prisma's timers stay real). */
export function setClock(at: Date) {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(at);
}

/** A fetch that answers through `sim`, then moves the clock `stepMs` on: each
 * Swello call "takes" that long. */
export const slowFetch = (sim: SwelloSim, stepMs: number) => async (input: string | URL | Request, init?: RequestInit) => {
  const response = await sim.fetch(input, init);
  vi.setSystemTime(Date.now() + stepMs);
  return response;
};

/** Swello's GET /v1/posts cache (owner: "cached ~5 min"): the first read of a
 * URL (path + query) is served to every read of that same URL for `ttlMs`. */
export class CachedSwelloSim extends SwelloSim {
  readonly cache = new Map<string, { at: number; body: string }>();
  constructor(readonly ttlMs = 5 * M) { super(); }
  override defaultAnswer(call: SimCall): Response {
    if (call.method !== "GET" || call.path !== "/v1/posts") return super.defaultAnswer(call);
    const key = `${call.path}?${call.query.toString()}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return new Response(hit.body, { status: 200, headers: { "content-type": "application/json", "x-cache": "hit" } });
    const body = JSON.stringify(this.feedBody(call));
    this.cache.set(key, { at: Date.now(), body });
    return new Response(body, { status: 200, headers: { "content-type": "application/json", "x-cache": "miss" } });
  }
  /** The live feed for this call, as SwelloSim's default answer builds it. */
  private feedBody(call: SimCall) {
    const status = call.query.get("status") ?? "all";
    const live = ["scheduled", "queued", "assigned", "in progress"];
    const rows = [...this.foreign, ...this.posts].filter(post => status === "all" || (status === "scheduled" ? live.includes(post.status) : post.status === status));
    return { data: { object: "list", total: rows.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: rows } };
  }
}
