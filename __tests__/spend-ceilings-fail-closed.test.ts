/**
 * Two V2 QA findings about ceilings on calls that spend something we do not
 * control, and one shared rule: lib/portfolio/rate-limit.ts:9-11 — an endpoint
 * that spends real money or infrastructure on each call uses `failClosed`.
 *
 *   tenancy-and-security-09  `checkRateLimit` fails OPEN unless `failClosed:
 *     true` is passed, so a Redis blip did not degrade the admin inspiration
 *     fan-out limiter, it REMOVED it: eight calls in a row admitted with the
 *     lane's Redis stopped, each driving unbounded, externally-metered RapidAPI
 *     / scraper / enrichment work, and nothing told anyone the ceiling was gone.
 *
 *   discord-notifications-16  POST /api/brand/messaging/discord/send-digest-now
 *     runs the whole org sweep INLINE with `force: true` — and `force` is
 *     exactly what drops the per-day marker guard. Two POSTs (a double-click, a
 *     browser retry on a slow inline response, or two leaders of the same org)
 *     delivered every member's digest twice, up to DIGEST_SENDS_PER_RUN_CAP =
 *     1000. The subsystem's own rule for a human-repeatable fan-out is a
 *     cooldown (`/trending` takes a 300 s Redis NX cooldown).
 *
 * Source guards: both routes need a live Redis and a session to exercise, and
 * the thing that decides the behaviour is the argument passed at the call site.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("checkRateLimit still fails OPEN by default — which is why callers must opt in", () => {
  it("the default is documented and unchanged", () => {
    const src = read("lib/rate-limit.ts");
    // The fail-open default is deliberate for cosmetic/read limiters; what
    // matters is that a spending endpoint says otherwise.
    expect(src).toMatch(/failClosed/);
    expect(src).toMatch(/failing open/);
  });
});

describe("an admin fan-out that spends metered vendor budget is fail-closed", () => {
  it("bulk-enrich-creators passes failClosed to its limiter", () => {
    const src = read("app/api/admin/inspiration/bulk-enrich-creators/route.ts");
    const call = src.slice(
      src.indexOf("checkRateLimit("),
      src.indexOf("if (!rl.allowed)"),
    );
    expect(call).toMatch(/failClosed:\s*true/);
  });
});

describe("the manual digest trigger is bounded by something other than the leader", () => {
  const src = read("app/api/brand/messaging/discord/send-digest-now/route.ts");

  it("takes a cooldown before running the sweep", () => {
    expect(src).toMatch(/checkRateLimit\(/);
    const before = src.slice(0, src.indexOf("runDailyDiscordDigest("));
    expect(
      before,
      "the cooldown must be taken BEFORE the sweep — a limiter after the " +
        "fan-out bounds nothing",
    ).toMatch(/checkRateLimit\(/);
  });

  it("keys the cooldown on the ORG, so two leaders of one org share it", () => {
    expect(src).toMatch(/send-digest-now:\$\{brandId\}/);
  });

  it("is fail-closed, and refuses with 429 rather than running twice", () => {
    expect(src).toMatch(/failClosed:\s*true/);
    expect(src).toMatch(/status:\s*429/);
  });
});

describe("the digest's per-day marker survives a failed manual re-send", () => {
  it("the claim release RESTORES the prior value instead of nulling it", () => {
    const src = read("worker/daily-discord-digest.ts");
    const release = src.slice(src.indexOf("catch (sendErr)"));
    // Nulling it destroyed a marker the 08:00 cron owned, so any later tick
    // that day delivered the same digest a second time.
    expect(release).toMatch(
      /discordDigestSentDay:\s*m\.discordDigestSentDay\s*\?\?\s*null/,
    );
    expect(release).not.toMatch(/data:\s*\{\s*discordDigestSentDay:\s*null\s*\}/);
  });
});
