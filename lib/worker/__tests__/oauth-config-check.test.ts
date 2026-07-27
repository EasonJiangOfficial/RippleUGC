/**
 * The worker's boot-time OAuth credential warning must name EVERY subsystem
 * the missing vars actually gate.
 *
 * The first version of this check (#1090) said the impact of a missing
 * GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET was "the drive-watch poll and/or the
 * drive-token-refresh cron". Those same two vars also gate every YouTube token
 * refresh in lib/token-refresh.ts — the nightly cron, the publish path's
 * expired-token retry, and payday view-refresh. An operator reading the old
 * message would conclude YouTube was fine and leave it rotting; that is the
 * defect these tests pin shut.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { WorkerRole } from "@/lib/worker/roles";
import {
  oauthConfigGaps,
  formatOAuthConfigGap,
} from "@/lib/worker/oauth-config-check";

const roles = (...r: WorkerRole[]): ReadonlySet<WorkerRole> => new Set(r);

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("GOOGLE_CLIENT_ID", "id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "secret");
});

describe("oauthConfigGaps", () => {
  it("reports nothing when every credential is configured", () => {
    expect(oauthConfigGaps(roles("publish", "housekeeping", "scrape"))).toEqual([]);
  });

  it("names YouTube subsystems, not just Drive, when the Google vars are missing", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");

    const [gap] = oauthConfigGaps(roles("housekeeping"));

    expect(gap.label).toBe("Google");
    expect(gap.missing).toEqual(["GOOGLE_CLIENT_ID"]);
    const text = gap.brokenSubsystems.join(" | ");
    // The regression: this used to mention ONLY Drive.
    expect(text).toMatch(/YouTube/i);
    expect(text).toMatch(/drive-token-refresh/i);
    expect(text).toMatch(/token-refresh cron/i);
  });

  it("names the publish path when the publish role is active", () => {
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");

    const [gap] = oauthConfigGaps(roles("publish"));

    expect(gap.brokenSubsystems.join(" | ")).toMatch(/publish path/i);
    // Drive's poll is NOT registered on a publish-only service — don't claim it.
    expect(gap.brokenSubsystems.join(" | ")).not.toMatch(/watch poll/i);
  });

  it("treats absent, empty and whitespace-only vars identically", () => {
    const original = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      expect(oauthConfigGaps(roles("scrape"))[0].missing).toEqual([
        "GOOGLE_CLIENT_ID",
      ]);
    } finally {
      if (original === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = original;
    }

    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    expect(oauthConfigGaps(roles("scrape"))[0].missing).toEqual([
      "GOOGLE_CLIENT_ID",
    ]);

    vi.stubEnv("GOOGLE_CLIENT_ID", "  \t ");
    expect(oauthConfigGaps(roles("scrape"))[0].missing).toEqual([
      "GOOGLE_CLIENT_ID",
    ]);
  });

  it("reports both var names when both are blank", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");

    expect(oauthConfigGaps(roles("scrape"))[0].missing).toEqual([
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ]);
  });

  it("stays SILENT about credentials no active role uses", () => {
    // Inspiration-Scraper's real shape: scrape,enrich with no TikTok vars. It
    // never refreshes a social token, so warning would be noise.
    vi.stubEnv("TIKTOK_CLIENT_KEY", "");
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "");

    expect(oauthConfigGaps(roles("scrape", "enrich"))).toEqual([]);
  });

  it("DOES warn about TikTok on a service that refreshes social tokens", () => {
    vi.stubEnv("TIKTOK_CLIENT_KEY", "");

    const gaps = oauthConfigGaps(roles("publish", "housekeeping"));

    expect(gaps.map((g) => g.label)).toEqual(["TikTok"]);
    expect(gaps[0].brokenSubsystems.join(" | ")).toMatch(/TikTok/i);
  });

  it("reports Google and TikTok independently when both are missing", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "");

    expect(
      oauthConfigGaps(roles("publish", "housekeeping", "scrape")).map(
        (g) => g.label,
      ),
    ).toEqual(["Google", "TikTok"]);
  });
});

describe("formatOAuthConfigGap", () => {
  it("names the vars, every broken subsystem, the roles, and who fixes it", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    const active = roles("scrape", "housekeeping");

    const msg = formatOAuthConfigGap(oauthConfigGaps(active)[0], active);

    expect(msg).toContain("GOOGLE_CLIENT_ID");
    expect(msg).toContain("scrape");
    expect(msg).toContain("housekeeping");
    expect(msg).toMatch(/YouTube/i);
    expect(msg).toMatch(/drive/i);
    expect(msg).toMatch(/no user action is required/i);
    expect(msg).toMatch(/operator/i);
    // The old message's misleading hedge must be gone.
    expect(msg).not.toMatch(/drive-watch poll and\/or/i);
  });
});
