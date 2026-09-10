import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");

const OPEN = 'if (roles.has("housekeeping")) cron.schedule("*/15 * * * *", () => {';
const CLOSE = '}, { name: "swello-status-sync" });';

/** The registration, from its role guard to the observed-cron close. */
function tickBody(): string {
  const start = source.indexOf(OPEN);
  expect(start, "no housekeeping */15 registration for swello-status-sync").toBeGreaterThan(-1);
  const end = source.indexOf(CLOSE, start);
  expect(end, "no observed-cron close for swello-status-sync").toBeGreaterThan(start);
  return source.slice(start, end + CLOSE.length);
}

/**
 * Every call the tick body makes, as a set of callee names.
 *
 * Comments, template literals and string literals are blanked first, so neither
 * prose nor a heartbeat message can introduce a call (`request(s)` in a message
 * is not a call to `request`) or hide one. Templates nest one level here, so
 * innermost backtick pairs are collapsed until none remain. Keywords that are
 * followed by a parenthesis (`if`, `catch`, `async () =>`, …) are dropped:
 * they are syntax, not callees.
 */
function calleesIn(body: string): Set<string> {
  let code = body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  for (let previous = ""; previous !== code; ) {
    previous = code;
    code = code.replace(/`[^`]*`/g, '""');
  }
  code = code.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const syntax = new Set(["if", "for", "while", "switch", "catch", "return", "typeof", "void", "new", "async", "await", "function", "do", "in", "of", "delete", "yield"]);
  return new Set(
    [...code.matchAll(/([A-Za-z_$][A-Za-z0-9_$.!]*)\s*\(/g)]
      .map(match => match[1].replace(/!/g, ""))
      .filter(name => !syntax.has(name)),
  );
}

it("mounts one finite 15-minute housekeeping observer with graceful shutdown", () => {
  expect(CRON_REGISTRY["swello-status-sync"]).toEqual({ schedule: "*/15 * * * *", role: "housekeeping", maxGapMs: 2700000 });
  expect(source).toContain('const swelloStatusObserver = roles.has("housekeeping") ? createSwelloStatusObserver() : null;');
  expect(source).toContain('if (swelloStatusObserver) installRetryShutdown({ close: () => swelloStatusObserver.shutdown() });');
  // MOVED (2026-09-10), not weakened. This line used to pin the tick body
  // verbatim as `void swelloStatusObserver!.run().catch(() => { console.error(
  // "[swello-status-sync] observation tick failed"); });` — i.e. it pinned a
  // registration with NO heartbeat and NO safeWithCronLock. That is the shape
  // the outbox-visibility ruling overturned: a replica that never booted wrote
  // nothing, logged nothing and alerted nothing. Every invariant the old line
  // carried (housekeeping guard, `*/15 * * * *`, the observed cron name, the
  // single run site, graceful shutdown) is re-asserted below, plus the two the
  // new ruling adds.
  expect(source).toMatch(/if \(roles\.has\("housekeeping"\)\) cron\.schedule\("\*\/15 \* \* \* \*", \(\) => \{\s*void safeWithCronLock\("swello-status-sync-tick", 120_000, async \(\) => \{/);
  expect(source).toMatch(/await swelloStatusObserver!\.run\(\);[\s\S]{0,2000}?await heartbeat\("swello-status-sync", "ok", message, Date\.now\(\) - start\);[\s\S]{0,600}?\}, \{ name: "swello-status-sync" \}\);/);
  expect(source).toMatch(/catch \(error\) \{\s*console\.error\("\[swello-status-sync\] observation tick failed"\);[\s\S]{0,400}?heartbeat\(\s*"swello-status-sync",\s*"error",/);
  // ⚠️ NON-REENTRANCY. `withCronLock` acquires `SET lock:cron:<name> NX`, and
  // the observer's own body already runs inside
  // `withCronLock("swello-status-sync", 120_000, …)`. An outer lock under the
  // SAME name would hold that exact key, the inner acquire would return
  // `{ ran: false }` every tick, and the lane would go permanently dark with
  // no error anywhere — a skipped lock is by design not a failure. The `-tick`
  // suffix is what keeps the two keyspaces disjoint.
  expect(source).not.toContain('safeWithCronLock("swello-status-sync"');
  expect(source.match(/name: "swello-status-sync"/g)).toHaveLength(1);
  expect(source.match(/swelloStatusObserver!\.run\(/g)).toHaveLength(1);
});

/**
 * ⛳ NOTHING ELSE MAY LIVE IN THIS TICK.
 *
 * The assertion the 2026-09-10 move retired was ONE regex over the whole tick
 * body, so it also pinned — as a side effect — that the body contained nothing
 * but what it quoted. The replacement regexes above bridge with
 * `[\s\S]{0,2000}?`, and 2000 characters of anything is exactly where a
 * provider write, a credit mutation or a notification would fit: every
 * assertion above would still pass with one added.
 *
 * HOW THE STRENGTH COMES BACK WITHOUT THE BRITTLENESS: instead of quoting the
 * body, this pins the SET of things it calls. Reordering, rewording the
 * heartbeat message, reformatting, adding comments, changing the try/catch
 * shape — all free. Adding a call to anything not on this list — which is what
 * "the observer must only observe" actually means — fails here and names the
 * new callee. `swelloStatusObserver.run` appearing exactly once is asserted
 * above, so the observer cannot be run twice either.
 */
it("calls NOTHING in the tick body but the lock, the observer and its heartbeat", () => {
  expect(calleesIn(tickBody())).toEqual(
    new Set(["roles.has", "cron.schedule", "safeWithCronLock", "swelloStatusObserver.run", "heartbeat", "Date.now", "console.error"]),
  );
});
