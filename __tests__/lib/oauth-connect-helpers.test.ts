/**
 * Tests for the Connect-button OAuth-completion helpers.
 *
 * These helpers feed the campaign-page success toast + post-connect polling
 * loop. They live in pure-function-land (no React, no Next, no network)
 * specifically so the user-visible behaviour can be locked down here:
 *
 *   - The success toast NEVER says "TikTok connected" for a YouTube
 *     connection (regression: prior ternary defaulted to TikTok for any
 *     unrecognised platform value).
 *   - Every Connect-button platform (incl. YouTube, which routes through
 *     PFM for USER + ADMIN) triggers the PFM reconcile + feed-scrape
 *     polling phases, so a fresh connect waits for its history to land.
 */
import { describe, it, expect } from "vitest";
import {
  GENERIC_PLATFORM_LABEL,
  PFM_MANAGED_PLATFORMS,
  PLATFORM_LABELS,
  SUPPORTED_PLATFORMS,
  isPfmManaged,
  normalisePlatform,
  resolvePlatformLabel,
  parseBoundElsewhere,
  parseBoundElsewhereFromQuery,
  CONNECT_PHASE1_MAX_ATTEMPTS,
  CONNECT_PHASE2_MAX_ATTEMPTS,
  CONNECT_POLL_INTERVAL_MS,
  CONNECT_POPUP_CLOSED_GRACE_MS,
  CONNECT_SPINNER_CAP_MS,
  CONNECT_STABLE_COUNT_TARGET,
  nextStableCount,
  shouldStopFeedPoll,
} from "@/lib/oauth-connect-helpers";

describe("oauth-connect-helpers — platform constants", () => {
  it("PFM-managed list covers every Connect-button platform (incl. YouTube)", () => {
    expect([...PFM_MANAGED_PLATFORMS].sort()).toEqual([
      "facebook",
      "instagram",
      "tiktok",
      "youtube",
    ]);
  });

  it("supported list covers all four platforms", () => {
    expect([...SUPPORTED_PLATFORMS].sort()).toEqual([
      "facebook",
      "instagram",
      "tiktok",
      "youtube",
    ]);
  });

  it("PLATFORM_LABELS has a display label for every supported platform", () => {
    for (const p of SUPPORTED_PLATFORMS) {
      expect(PLATFORM_LABELS[p]).toBeTruthy();
    }
  });
});

describe("normalisePlatform", () => {
  it("returns lowercase canonical key for known platforms", () => {
    expect(normalisePlatform("instagram")).toBe("instagram");
    expect(normalisePlatform("tiktok")).toBe("tiktok");
    expect(normalisePlatform("youtube")).toBe("youtube");
    expect(normalisePlatform("facebook")).toBe("facebook");
  });

  it("is case-insensitive", () => {
    expect(normalisePlatform("YOUTUBE")).toBe("youtube");
    expect(normalisePlatform("YouTube")).toBe("youtube");
    expect(normalisePlatform("Instagram")).toBe("instagram");
    expect(normalisePlatform("TIKTOK")).toBe("tiktok");
  });

  it("trims surrounding whitespace", () => {
    expect(normalisePlatform("  youtube ")).toBe("youtube");
    expect(normalisePlatform("\ntiktok\t")).toBe("tiktok");
  });

  it("returns null for unrecognised, empty, or non-string input", () => {
    // (facebook became a supported platform in the FB integration — use a
    // genuinely unsupported slug as the unknown example.)
    expect(normalisePlatform("myspace")).toBeNull();
    expect(normalisePlatform("")).toBeNull();
    expect(normalisePlatform("   ")).toBeNull();
    expect(normalisePlatform(null)).toBeNull();
    expect(normalisePlatform(undefined)).toBeNull();
    // Defensive: callers may pass through whatever lands on a postMessage
    // payload, so a wrong-type value must not throw.
    expect(normalisePlatform(123 as unknown as string)).toBeNull();
  });
});

describe("resolvePlatformLabel", () => {
  it("returns the canonical display label for each supported platform", () => {
    expect(resolvePlatformLabel("instagram")).toBe("Instagram");
    expect(resolvePlatformLabel("tiktok")).toBe("TikTok");
    expect(resolvePlatformLabel("youtube")).toBe("YouTube");
    expect(resolvePlatformLabel("facebook")).toBe("Facebook");
  });

  it("is case-insensitive (YouTube success toast must not say TikTok)", () => {
    expect(resolvePlatformLabel("YOUTUBE")).toBe("YouTube");
    expect(resolvePlatformLabel("YouTube")).toBe("YouTube");
    expect(resolvePlatformLabel("INSTAGRAM")).toBe("Instagram");
    expect(resolvePlatformLabel("TIKTOK")).toBe("TikTok");
  });

  it("trims whitespace before looking up", () => {
    expect(resolvePlatformLabel("  youtube")).toBe("YouTube");
    expect(resolvePlatformLabel(" tiktok ")).toBe("TikTok");
  });

  it("falls back to a generic label for unknown / empty / null input", () => {
    // CRITICAL: regression guard — used to fall through to "TikTok" for any
    // unrecognised string, which mis-labelled YouTube success toasts.
    expect(resolvePlatformLabel("myspace")).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel("")).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel(null)).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel(undefined)).toBe(GENERIC_PLATFORM_LABEL);
    expect(resolvePlatformLabel("Account")).toBe(GENERIC_PLATFORM_LABEL);
  });
});

describe("isPfmManaged", () => {
  it("returns true for every Connect-button platform (all PFM-hosted connects)", () => {
    expect(isPfmManaged("instagram")).toBe(true);
    expect(isPfmManaged("tiktok")).toBe(true);
    expect(isPfmManaged("facebook")).toBe(true);
    // YouTube routes through PFM for USER + ADMIN since the provider
    // rework; treating it as non-PFM made the campaign page skip the
    // feed-scrape poll, so a fresh YouTube connect never waited for its
    // history. The polling loops are attempt-capped, so the reviewer
    // (direct OAuth) flow is bounded too.
    expect(isPfmManaged("youtube")).toBe(true);
  });

  it("is case-insensitive (callers pass UPPERCASE state-machine values)", () => {
    expect(isPfmManaged("INSTAGRAM")).toBe(true);
    expect(isPfmManaged("TIKTOK")).toBe(true);
    expect(isPfmManaged("YOUTUBE")).toBe(true);
  });

  it("returns false for unknown / empty / null input (no PFM polling on garbage)", () => {
    expect(isPfmManaged("myspace")).toBe(false);
    expect(isPfmManaged("")).toBe(false);
    expect(isPfmManaged(null)).toBe(false);
    expect(isPfmManaged(undefined)).toBe(false);
  });
});

describe("parseBoundElsewhere", () => {
  it("returns the boundElsewhere array when every item is well-formed, defaulting reason to bound_elsewhere", () => {
    const body = {
      boundElsewhere: [
        { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Growth Push" },
        { platform: "TIKTOK", campaignId: "camp-2", campaignName: null },
      ],
    };
    expect(parseBoundElsewhere(body)).toEqual([
      { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Growth Push", reason: "bound_elsewhere" },
      { platform: "TIKTOK", campaignId: "camp-2", campaignName: null, reason: "bound_elsewhere" },
    ]);
  });

  it("returns [] when boundElsewhere is missing, not an array, or the body is garbage", () => {
    expect(parseBoundElsewhere({})).toEqual([]);
    expect(parseBoundElsewhere({ boundElsewhere: "nope" })).toEqual([]);
    expect(parseBoundElsewhere({ boundElsewhere: null })).toEqual([]);
    expect(parseBoundElsewhere(null)).toEqual([]);
    expect(parseBoundElsewhere(undefined)).toEqual([]);
    expect(parseBoundElsewhere("garbage")).toEqual([]);
    expect(parseBoundElsewhere(42)).toEqual([]);
  });

  it("filters out malformed items instead of throwing (platform must be a string)", () => {
    const body = {
      boundElsewhere: [
        { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Ok" },
        { platform: 123, campaignId: "camp-2", campaignName: "Bad platform type" },
        { campaignId: "camp-3", campaignName: "Missing platform" },
        null,
        "not an object",
      ],
    };
    expect(parseBoundElsewhere(body)).toEqual([
      { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Ok", reason: "bound_elsewhere" },
    ]);
  });

  it("filters out items missing campaignId — the real BoundElsewhereOutcome contract always includes it", () => {
    // Matches lib/providers/pfm-reconcile.ts's BoundElsewhereOutcome, which
    // always sets campaignId (bound_elsewhere reports the current OR
    // requested campaign id, never omits it). A response missing it is
    // malformed and must be dropped, not rendered with an undefined id.
    const body = {
      boundElsewhere: [{ platform: "INSTAGRAM", campaignName: "No id" }],
    };
    expect(parseBoundElsewhere(body)).toEqual([]);
  });

  // C3 (round 2): the R3 slot_occupied outcome must be distinguishable from
  // the original bound_elsewhere case so callers render the right copy.
  describe("reason passthrough (C3)", () => {
    it("passes through reason: 'slot_occupied' when the server sets it", () => {
      const body = {
        boundElsewhere: [
          { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Growth Push", reason: "slot_occupied" },
        ],
      };
      expect(parseBoundElsewhere(body)).toEqual([
        { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "Growth Push", reason: "slot_occupied" },
      ]);
    });

    it("defaults an EXPLICITLY-omitted reason field to 'bound_elsewhere' (pre-C3 server response shape)", () => {
      // Simulates a response from before this field existed — no `reason`
      // key at all on the wire.
      const body = {
        boundElsewhere: [
          { platform: "TIKTOK", campaignId: "camp-2", campaignName: "Q3 Launch" },
        ],
      };
      const parsed = parseBoundElsewhere(body);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].reason).toBe("bound_elsewhere");
    });

    it("normalises an unrecognised/garbage reason value to 'bound_elsewhere' rather than passing it through raw", () => {
      const body = {
        boundElsewhere: [
          { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "X", reason: "totally_made_up" },
        ],
      };
      const parsed = parseBoundElsewhere(body);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].reason).toBe("bound_elsewhere");
    });

    it("preserves reason per-item when a mixed batch has both outcome types", () => {
      const body = {
        boundElsewhere: [
          { platform: "INSTAGRAM", campaignId: "camp-1", campaignName: "A", reason: "bound_elsewhere" },
          { platform: "TIKTOK", campaignId: "camp-2", campaignName: "B", reason: "slot_occupied" },
        ],
      };
      const parsed = parseBoundElsewhere(body);
      expect(parsed[0].reason).toBe("bound_elsewhere");
      expect(parsed[1].reason).toBe("slot_occupied");
    });
  });
});

/* ------------------------------------------------------------------ *
 * parseBoundElsewhereFromQuery — the mobile full-page-redirect channel.
 *
 * These params are ATTACKER-FORGEABLE (anyone can craft the return URL), so
 * the helper must: drop malformed/oversized payloads, normalize a forged
 * `reason` through the SAME rules as the trusted API path, and carry the
 * campaign name only ever as an INERT string (rendering safety is React's job
 * — the helper never strips it, so we assert it survives verbatim as data).
 * ------------------------------------------------------------------ */
describe("parseBoundElsewhereFromQuery (redirect channel)", () => {
  function q(params: Record<string, string>): URLSearchParams {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) p.set(k, v);
    return p;
  }

  it("reconstructs a well-formed slot_occupied outcome (accepts URLSearchParams)", () => {
    expect(
      parseBoundElsewhereFromQuery(
        q({
          be_platform: "INSTAGRAM",
          be_campaignId: "camp-1",
          be_campaignName: "Growth Push",
          be_reason: "slot_occupied",
        }),
      ),
    ).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-1",
        campaignName: "Growth Push",
        reason: "slot_occupied",
      },
    ]);
  });

  it("accepts a raw query string and decodes percent/plus encoding", () => {
    expect(
      parseBoundElsewhereFromQuery(
        "be_platform=INSTAGRAM&be_campaignId=camp-1&be_campaignName=Growth+Push&be_reason=bound_elsewhere",
      ),
    ).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-1",
        campaignName: "Growth Push",
        reason: "bound_elsewhere",
      },
    ]);
  });

  it("returns [] when the required be_platform / be_campaignId keys are absent", () => {
    expect(parseBoundElsewhereFromQuery(q({}))).toEqual([]);
    expect(
      parseBoundElsewhereFromQuery(q({ be_platform: "INSTAGRAM" })),
    ).toEqual([]);
    expect(
      parseBoundElsewhereFromQuery(q({ be_campaignId: "camp-1" })),
    ).toEqual([]);
  });

  it("defaults a missing reason to bound_elsewhere; name may be absent (null)", () => {
    expect(
      parseBoundElsewhereFromQuery(
        q({ be_platform: "TIKTOK", be_campaignId: "camp-2" }),
      ),
    ).toEqual([
      {
        platform: "TIKTOK",
        campaignId: "camp-2",
        campaignName: null,
        reason: "bound_elsewhere",
      },
    ]);
  });

  // MUTATION SMOKE (c): the redirect path funnels through parseBoundElsewhere.
  // Remove that normalization and a forged `reason` would pass through raw —
  // this assertion goes RED.
  it("normalizes a forged/unknown reason to bound_elsewhere (never raw passthrough)", () => {
    const parsed = parseBoundElsewhereFromQuery(
      q({
        be_platform: "INSTAGRAM",
        be_campaignId: "camp-1",
        be_campaignName: "X",
        be_reason: "totally_made_up",
      }),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].reason).toBe("bound_elsewhere");
  });

  it("only ever yields slot_occupied for the EXACT literal reason", () => {
    expect(
      parseBoundElsewhereFromQuery(
        q({ be_platform: "INSTAGRAM", be_campaignId: "c", be_reason: "slot_occupied " }),
      )[0].reason,
    ).toBe("bound_elsewhere"); // trailing space ⇒ not the literal
    expect(
      parseBoundElsewhereFromQuery(
        q({ be_platform: "INSTAGRAM", be_campaignId: "c", be_reason: "slot_occupied" }),
      )[0].reason,
    ).toBe("slot_occupied");
  });

  it("carries a `<script>`/javascript: campaign name verbatim as INERT DATA (never strips, never executes)", () => {
    // The helper does NOT sanitize the string — it returns it as-is so React
    // can render it as inert text. What it must NOT do is treat it as anything
    // other than an opaque string.
    const scriptName = "<script>alert(1)</script>";
    expect(
      parseBoundElsewhereFromQuery(
        q({
          be_platform: "INSTAGRAM",
          be_campaignId: "camp-1",
          be_campaignName: scriptName,
          be_reason: "bound_elsewhere",
        }),
      ),
    ).toEqual([
      {
        platform: "INSTAGRAM",
        campaignId: "camp-1",
        campaignName: scriptName,
        reason: "bound_elsewhere",
      },
    ]);
    // A javascript: URI name is likewise just data.
    expect(
      parseBoundElsewhereFromQuery(
        q({
          be_platform: "TIKTOK",
          be_campaignId: "camp-2",
          be_campaignName: "javascript:alert(document.cookie)",
        }),
      )[0].campaignName,
    ).toBe("javascript:alert(document.cookie)");
  });

  it("drops an oversized (forged ~10KB) campaign name entirely — outcome absent", () => {
    const huge = "x".repeat(10_000);
    expect(
      parseBoundElsewhereFromQuery(
        q({
          be_platform: "INSTAGRAM",
          be_campaignId: "camp-1",
          be_campaignName: huge,
          be_reason: "slot_occupied",
        }),
      ),
    ).toEqual([]);
  });

  it("drops oversized required keys (platform / campaignId) as absent", () => {
    expect(
      parseBoundElsewhereFromQuery(
        q({ be_platform: "x".repeat(100), be_campaignId: "camp-1" }),
      ),
    ).toEqual([]);
    expect(
      parseBoundElsewhereFromQuery(
        q({ be_platform: "INSTAGRAM", be_campaignId: "y".repeat(500) }),
      ),
    ).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 * Post-connect polling — loop bounds + termination
 *
 * These lock the user-visible guarantees behind the "connect shows
 * loading but you still have to refresh" fix:
 *   - The loading/syncing indicator ALWAYS resolves (attempt cap forces
 *     a stop — no infinite spinner).
 *   - The account shows BEFORE posts finish syncing (phase 1 reconcile is
 *     separate from + shorter than the phase 2 feed scrape).
 *   - The page keeps re-fetching while the feed count climbs (the stable
 *     tracker resets on any change), so the videos land without a manual
 *     refresh.
 * ------------------------------------------------------------------ */
describe("connect polling — constants", () => {
  it("phase 1 (account reconcile) is shorter than phase 2 (feed scrape)", () => {
    // The account row must surface fast so the connected account renders
    // promptly; the feed scrape (videos/posts) is allowed to run longer in
    // the background behind a non-blocking syncing indicator.
    expect(CONNECT_PHASE1_MAX_ATTEMPTS).toBeGreaterThan(0);
    expect(CONNECT_PHASE2_MAX_ATTEMPTS).toBeGreaterThan(
      CONNECT_PHASE1_MAX_ATTEMPTS,
    );
  });

  it("poll interval and watchdog timings are sane positive durations", () => {
    expect(CONNECT_POLL_INTERVAL_MS).toBeGreaterThan(0);
    expect(CONNECT_POPUP_CLOSED_GRACE_MS).toBeGreaterThan(0);
    // The hard cap must outlast a full phase-1 reconcile plus signal
    // latency — otherwise the spinner could be killed mid-reconcile.
    expect(CONNECT_SPINNER_CAP_MS).toBeGreaterThan(
      CONNECT_PHASE1_MAX_ATTEMPTS * CONNECT_POLL_INTERVAL_MS,
    );
  });

  it("settles a scrape after two consecutive equal counts", () => {
    expect(CONNECT_STABLE_COUNT_TARGET).toBe(2);
  });
});

describe("nextStableCount", () => {
  it("increments when the new count equals the previous non-zero count", () => {
    expect(nextStableCount({ count: 5, prevCount: 5, stableCount: 0 })).toBe(1);
    expect(nextStableCount({ count: 5, prevCount: 5, stableCount: 1 })).toBe(2);
  });

  it("resets to 0 when the count changes (feed still scraping)", () => {
    // The count climbing means posts are still landing — the loop must keep
    // re-fetching, NOT settle early. This is what makes videos appear
    // without a manual refresh.
    expect(nextStableCount({ count: 7, prevCount: 5, stableCount: 1 })).toBe(0);
    expect(nextStableCount({ count: 5, prevCount: 7, stableCount: 1 })).toBe(0);
  });

  it("never settles on a zero count (a 0-post account is not 'synced')", () => {
    expect(nextStableCount({ count: 0, prevCount: 0, stableCount: 1 })).toBe(0);
    expect(nextStableCount({ count: 0, prevCount: -1, stableCount: 0 })).toBe(0);
  });
});

describe("shouldStopFeedPoll", () => {
  const target = CONNECT_STABLE_COUNT_TARGET;
  const max = CONNECT_PHASE2_MAX_ATTEMPTS;

  it("stops once the count has been stable for the target streak", () => {
    expect(
      shouldStopFeedPoll({
        attempt: 3,
        maxAttempts: max,
        stableCount: target,
        stableTarget: target,
      }),
    ).toBe(true);
  });

  it("keeps polling while the feed is still settling", () => {
    expect(
      shouldStopFeedPoll({
        attempt: 3,
        maxAttempts: max,
        stableCount: target - 1,
        stableTarget: target,
      }),
    ).toBe(false);
  });

  it("ALWAYS terminates at the attempt cap even if the count never settles", () => {
    // CRITICAL: this is the guarantee that the syncing indicator can never
    // spin forever. A brand-new account whose feed never returns posts
    // (count stuck at 0 → stableCount stuck at 0) must still stop the loop.
    expect(
      shouldStopFeedPoll({
        attempt: max,
        maxAttempts: max,
        stableCount: 0,
        stableTarget: target,
      }),
    ).toBe(true);
    expect(
      shouldStopFeedPoll({
        attempt: max + 1,
        maxAttempts: max,
        stableCount: 0,
        stableTarget: target,
      }),
    ).toBe(true);
  });

  it("simulated full loop: stops only at settle or cap, never hangs", () => {
    // Drive the exact loop the pages run: a count that climbs forever would
    // hang WITHOUT the cap; assert the loop terminates regardless.
    function runLoop(counts: number[]): { attempts: number; stopped: boolean } {
      let stableCount = 0;
      let prevCount = -1;
      for (let i = 0; ; i++) {
        const count = counts[Math.min(i, counts.length - 1)] ?? 0;
        stableCount = nextStableCount({ count, prevCount, stableCount });
        prevCount = count;
        if (
          shouldStopFeedPoll({
            attempt: i + 1,
            maxAttempts: max,
            stableCount,
            stableTarget: target,
          })
        ) {
          return { attempts: i + 1, stopped: true };
        }
      }
    }

    // Settles early once the count holds: 10, 10 → stop on the 2nd equal.
    const settled = runLoop([5, 8, 10, 10, 10]);
    expect(settled.stopped).toBe(true);
    expect(settled.attempts).toBeLessThan(max);

    // Count climbs every single attempt → never "stable" → the cap is the
    // only thing that stops it. Must terminate at exactly `max`.
    const everClimbing = runLoop(
      Array.from({ length: max + 5 }, (_, i) => i + 1),
    );
    expect(everClimbing.stopped).toBe(true);
    expect(everClimbing.attempts).toBe(max);

    // Zero posts forever (account with an empty feed) → cap stops it.
    const empty = runLoop([0]);
    expect(empty.stopped).toBe(true);
    expect(empty.attempts).toBe(max);
  });
});
