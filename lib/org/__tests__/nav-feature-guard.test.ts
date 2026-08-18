/**
 * Tests lib/org/nav-feature-guard.ts — the SERVER half of the
 * "What people see → Team members" toggles.
 *
 * The bug this exists for: an owner switched VAs off and VAs stayed in their
 * own sidebar, because the old rule exempted the owner. Two halves had to
 * change and both are asserted here:
 *   1. OWNER and MANAGER are ONE group, and its toggles apply to the owner.
 *   2. "Off" makes the ROUTE refuse, not just the nav row — a hidden page that
 *      still answers on a direct URL is the half-fix that made the toggle look
 *      dead in the first place.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const teamFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => findUnique(...a) },
    brandTeamMember: { findUnique: (...a: unknown[]) => teamFindUnique(...a) },
  },
}));

import {
  GATEABLE_NAV_FEATURE_KEYS,
  isNavFeatureVisible,
  refuseHiddenNavFeature,
} from "@/lib/org/nav-feature-guard";

const ORG = "org-1";

/** Seed the org row + the viewer's seat. `seat: null` = no seat (plain user). */
function seed(hiddenNavItems: string[], seat: string | null) {
  findUnique.mockResolvedValue({ hiddenNavItems });
  teamFindUnique.mockResolvedValue(seat ? { role: seat } : null);
}

beforeEach(() => {
  findUnique.mockReset();
  teamFindUnique.mockReset();
});

describe("the owner-and-manager group", () => {
  it("404s the OWNER (the org's own account) when the group's key is off", async () => {
    seed(["staff:manager:vas"], null);
    // viewerUserId === orgId is the owner login. It used to short-circuit to
    // `null` here; that exemption was the reported bug.
    const denied = await refuseHiddenNavFeature(ORG, ORG, "vas");
    expect(denied?.status).toBe(404);
    expect(await denied?.json()).toEqual({ error: "vas_hidden" });
  });

  it("404s a MANAGER seat on the same key", async () => {
    seed(["staff:manager:vas"], "MANAGER");
    expect((await refuseHiddenNavFeature(ORG, "mgr-1", "vas"))?.status).toBe(
      404,
    );
  });

  it("does NOT affect editors or VAs", async () => {
    for (const [seat, viewer] of [
      ["EDITOR", "ed-1"],
      ["HEAD_EDITOR", "he-1"],
      ["VA", "va-1"],
    ] as const) {
      seed(["staff:manager:vas"], seat);
      expect(await refuseHiddenNavFeature(ORG, viewer, "vas")).toBeNull();
    }
  });
});

describe("editor and VA toggles do not reach the leadership", () => {
  it("an editor/VA key never refuses the owner or a manager", async () => {
    for (const [seat, viewer] of [
      [null, ORG],
      ["MANAGER", "mgr-1"],
    ] as const) {
      seed(["staff:editor:team", "staff:va:team"], seat);
      expect(await refuseHiddenNavFeature(ORG, viewer, "team")).toBeNull();
    }
  });

  it("but it does refuse the role it names", async () => {
    seed(["staff:editor:team"], "EDITOR");
    expect((await refuseHiddenNavFeature(ORG, "ed-1", "team"))?.status).toBe(
      404,
    );
    seed(["staff:editor:team"], "VA");
    expect(await refuseHiddenNavFeature(ORG, "va-1", "team")).toBeNull();
  });
});

describe("⛔ the owner can always reach Settings", () => {
  it("`settings` is not a gateable key at all", () => {
    expect(GATEABLE_NAV_FEATURE_KEYS).not.toContain("settings");
    // Nor is anything else load-bearing, or anything with its own master.
    for (const key of [
      "settings",
      "dashboard",
      "creators",
      "roadmap",
      "alerts",
      "opportunities",
    ]) {
      expect(GATEABLE_NAV_FEATURE_KEYS as readonly string[]).not.toContain(key);
    }
  });

  it("even a hand-crafted staff:manager:settings row cannot gate a route", async () => {
    seed(["staff:manager:settings"], null);
    // The key is not gateable, so no route can ever be guarded on it; and the
    // predicate refuses to act on it for this group anyway.
    expect(
      await refuseHiddenNavFeature(
        ORG,
        ORG,
        "settings" as unknown as (typeof GATEABLE_NAV_FEATURE_KEYS)[number],
      ),
    ).toBeNull();
  });
});

describe("nothing is lost on deploy", () => {
  it("an org with no stored keys keeps every feature", async () => {
    for (const key of GATEABLE_NAV_FEATURE_KEYS) {
      seed([], null);
      expect(await refuseHiddenNavFeature(ORG, ORG, key)).toBeNull();
    }
  });

  it("LEGACY unprefixed team/editors/vas keys never reach the owner group", async () => {
    // Written while the owner was exempt — they meant "hide from staff".
    // Honouring them for the owner would silently strip nav rows on deploy.
    for (const key of ["team", "editors", "vas"] as const) {
      seed([key], null);
      expect(await refuseHiddenNavFeature(ORG, ORG, key)).toBeNull();
      seed([key], "MANAGER");
      expect(await refuseHiddenNavFeature(ORG, "mgr-1", key)).toBeNull();
      // ...but a staff seat is still refused, exactly as before this change.
      seed([key], "VA");
      expect((await refuseHiddenNavFeature(ORG, "va-1", key))?.status).toBe(404);
    }
  });
});

describe("fails open, never closed", () => {
  it("a missing org row keeps the feature", async () => {
    findUnique.mockResolvedValue(null);
    teamFindUnique.mockResolvedValue(null);
    expect(await isNavFeatureVisible(ORG, ORG, "team")).toBe(true);
  });

  it("a missing viewer keeps the feature and reads nothing", async () => {
    expect(await isNavFeatureVisible(ORG, null, "team")).toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("an unrecognised seat grants nothing but hides nothing", async () => {
    seed(["staff:manager:vas", "staff:editor:vas", "staff:va:vas"], "INTERN");
    expect(await refuseHiddenNavFeature(ORG, "intern-1", "vas")).toBeNull();
  });
});
