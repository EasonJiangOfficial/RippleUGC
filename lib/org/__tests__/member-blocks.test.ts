/**
 * GUARD: lib/org/member-blocks.ts — the ONE shared member-block list.
 *
 * This module is the whole reason the block toggles cannot half-apply, exactly
 * as lib/org/hideable-nav-items.ts is for the sidebar: the settings card, the
 * members-view route, the SSR tab gate, and the member sidebar all import THIS
 * list, so a key can never exist in one place but not the other. These tests
 * pin the properties that make that true, and they DERIVE their expectations
 * from the tree rather than restating a hand-written list — a guard that cannot
 * fail is worse than no guard.
 *
 * The load-bearing ones:
 *  - MONEY: no key/label/description may name money. A "show earnings" style
 *    block would be a settings-page route around all three money pins on the
 *    member payload, so it is banned at the source of the list.
 *  - LEGACY SUBSUMPTION: `showMemberCommunityAnalytics=false` must still resolve
 *    to every analytics block hidden, which is what keeps an existing community
 *    behaving EXACTLY as it does today.
 *  - NO DEAD TOGGLE: every key this list offers must actually be read by a
 *    server-side filter (comments stripped first — prose has outranked real
 *    code in this repo before).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { stripComments } from "@/__tests__/design/strip-comments";
import {
  MEMBER_BLOCKS,
  MEMBER_BLOCK_KEYS,
  ANALYTICS_MASTER_BLOCK_KEYS,
  TREND_CARD_BLOCKS,
  DASHBOARD_CARD_INVENTORY,
  DASHBOARD_TOP_LEVEL_BLOCKS,
  NAVBAR_MEMBER_BLOCKS,
  resolveHiddenMemberBlocks,
  resolveHiddenDashboardCards,
  normalizeHiddenMemberBlocks,
  isMemberBlockHidden,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

const ROOT = process.cwd();
function readStripped(rel: string): string {
  return stripComments(readFileSync(path.join(ROOT, rel), "utf8"));
}

describe("member-blocks — the list itself", () => {
  it("has at least one block and no duplicate keys", () => {
    expect(MEMBER_BLOCKS.length).toBeGreaterThan(0);
    const keys = MEMBER_BLOCKS.map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("MEMBER_BLOCK_KEYS is DERIVED from the list (cannot drift)", () => {
    expect([...MEMBER_BLOCK_KEYS].sort()).toEqual(
      MEMBER_BLOCKS.map((b) => b.key).sort(),
    );
  });

  it("ANALYTICS_MASTER_BLOCK_KEYS is DERIVED from coveredByAnalyticsMaster", () => {
    expect([...ANALYTICS_MASTER_BLOCK_KEYS].sort()).toEqual(
      MEMBER_BLOCKS.filter((b) => b.coveredByAnalyticsMaster)
        .map((b) => b.key)
        .sort(),
    );
    // Non-empty, else the legacy-subsumption test below could not fail.
    expect(ANALYTICS_MASTER_BLOCK_KEYS.size).toBeGreaterThan(0);
  });

  it("every block declares a kind the docblock defines", () => {
    for (const block of MEMBER_BLOCKS) {
      expect(["payload", "master"]).toContain(block.kind);
      expect(block.label.length).toBeGreaterThan(0);
      expect(block.description.length).toBeGreaterThan(0);
    }
  });
});

// ─────────────────────────── THE MONEY PIN ────────────────────────────────
// A lane made the member view money-free with three independent pins. A
// "show earnings" toggle would defeat all three from the settings page.
describe("member-blocks — NO money block may ever exist", () => {
  const MONEY_TERMS = [
    "earning",
    "earnings",
    "payout",
    "payment",
    "revenue",
    "commission",
    "invoice",
    "salary",
    "wage",
    "paid",
    "$",
  ];

  it("no MEMBER-facing key, label, or description names money", () => {
    for (const block of MEMBER_BLOCKS) {
      if (block.surfaces && !block.surfaces.includes("member")) continue;
      const haystack =
        `${block.key} ${block.label} ${block.description}`.toLowerCase();
      for (const term of MONEY_TERMS) {
        expect(
          haystack.includes(term),
          `block "${block.key}" mentions money term "${term}"`,
        ).toBe(false);
      }
    }
  });

  it("the shared list SOURCE names no money field either (comments stripped)", () => {
    const src = readStripped("lib/org/member-blocks.ts").toLowerCase();
    for (const term of ["totalearnings", "earningsdelta", "payoutamount"]) {
      expect(src.includes(term), `money field "${term}" in the block list`).toBe(
        false,
      );
    }
  });
});

// ───────────────────── LEGACY COARSE FLAG SUBSUMPTION ─────────────────────
describe("resolveHiddenMemberBlocks — the ONE precedence rule", () => {
  it("a pristine org hides NOTHING (today's behaviour preserved on deploy)", () => {
    expect(resolveHiddenMemberBlocks({}).size).toBe(0);
    expect(
      resolveHiddenMemberBlocks({
        hiddenMemberBlocks: [],
        showMemberCommunityAnalytics: true,
      }).size,
    ).toBe(0);
  });

  it("showMemberCommunityAnalytics=false hides EVERY analytics block", () => {
    const hidden = resolveHiddenMemberBlocks({
      showMemberCommunityAnalytics: false,
    });
    for (const key of ANALYTICS_MASTER_BLOCK_KEYS) {
      expect(hidden.has(key), `legacy flag did not hide "${key}"`).toBe(true);
    }
  });

  it("the master can only ADD — it never un-hides a per-block key", () => {
    // "course" is NOT covered by the master; with the master ON it must still
    // be hidden when the per-block list says so.
    const hidden = resolveHiddenMemberBlocks({
      hiddenMemberBlocks: ["course"],
      showMemberCommunityAnalytics: true,
    });
    expect(hidden.has("course")).toBe(true);
    // And with the master OFF the per-block key survives alongside the five.
    const both = resolveHiddenMemberBlocks({
      hiddenMemberBlocks: ["course"],
      showMemberCommunityAnalytics: false,
    });
    expect(both.has("course")).toBe(true);
    expect(both.size).toBe(ANALYTICS_MASTER_BLOCK_KEYS.size + 1);
  });

  it("per-block hiding works one key at a time with the master ON", () => {
    for (const block of MEMBER_BLOCKS) {
      const hidden = resolveHiddenMemberBlocks({
        hiddenMemberBlocks: [block.key],
        showMemberCommunityAnalytics: true,
      });
      expect(hidden.has(block.key)).toBe(true);
      if (!block.parent) {
        for (const other of MEMBER_BLOCKS) {
          if (other.key === block.key) continue;
          if (other.parent === block.key) {
            expect(hidden.has(other.key)).toBe(true);
            continue;
          }
          expect(hidden.has(other.key)).toBe(false);
        }
      }
    }
  });

  it("group off hides every Trend charts child; unset flags hide nothing", () => {
    expect(resolveHiddenMemberBlocks({}).size).toBe(0);
    expect(
      resolveHiddenDashboardCards({ hiddenMemberBlocks: null }).size,
    ).toBe(0);
    const groupOff = resolveHiddenMemberBlocks({
      hiddenMemberBlocks: ["trends"],
      showMemberCommunityAnalytics: true,
    });
    expect(groupOff.has("trends")).toBe(true);
    for (const child of TREND_CARD_BLOCKS) {
      expect(groupOff.has(child.key)).toBe(true);
    }
    const oneChild = resolveHiddenDashboardCards({
      hiddenMemberBlocks: ["cadence"],
    });
    expect(oneChild.has("cadence")).toBe(true);
    expect(oneChild.has("joins")).toBe(false);
    expect(oneChild.has("trends")).toBe(false);
  });

  it("unknown / stale / non-string keys are INERT (allowlist)", () => {
    const hidden = resolveHiddenMemberBlocks({
      hiddenMemberBlocks: [
        "retiredBlock",
        "retiredDashboard",
        "",
        // deliberately malformed values a bad client could persist
        ...([42, null, { key: "hero" }] as unknown as string[]),
      ],
    });
    expect(hidden.size).toBe(0);
  });

  it("a non-array column value reads as nothing hidden", () => {
    expect(
      resolveHiddenMemberBlocks({
        hiddenMemberBlocks: "hero" as unknown as string[],
      }).size,
    ).toBe(0);
    expect(resolveHiddenMemberBlocks({ hiddenMemberBlocks: null }).size).toBe(0);
  });

  it("isMemberBlockHidden agrees with the resolver for every key", () => {
    for (const block of MEMBER_BLOCKS) {
      const org = { hiddenMemberBlocks: [block.key] };
      expect(isMemberBlockHidden(org, block.key)).toBe(true);
      for (const other of MEMBER_BLOCKS) {
        if (other.key === block.key) continue;
        if (other.parent === block.key) {
          expect(isMemberBlockHidden(org, other.key)).toBe(true);
          continue;
        }
        expect(isMemberBlockHidden(org, other.key)).toBe(false);
      }
    }
  });
});

describe("normalizeHiddenMemberBlocks — what is allowed to be PERSISTED", () => {
  it("drops unknown keys, de-dupes, and sorts", () => {
    expect(
      normalizeHiddenMemberBlocks(["course", "nope", "course", "hero"]),
    ).toEqual(["course", "hero"]);
  });

  it("accepts every key the settings card can produce", () => {
    const all = MEMBER_BLOCKS.map((b) => b.key);
    expect(normalizeHiddenMemberBlocks(all).sort()).toEqual([...all].sort());
  });

  it("an empty write is an empty array (shows everything)", () => {
    expect(normalizeHiddenMemberBlocks([])).toEqual([]);
  });
});

// ──────────────────────────── NO DEAD TOGGLE ──────────────────────────────
// A key the settings card offers but no filter reads would be a control that
// controls nothing — the exact failure this module exists to prevent.
describe("member-blocks — every offered key is ACTED ON by a server filter", () => {
  /**
   * Sources that decide, server-side, whether a block's data is produced. Read
   * with comments STRIPPED so a key named only in prose cannot satisfy this.
   */
  const FILTER_SOURCES = [
    "app/api/community/[communityId]/members-view/route.ts",
    "app/community-view/[communityId]/page.tsx",
    "app/api/creator/programs/route.ts",
    "app/api/community/member/course/route.ts",
    "app/api/community/courses/lessons/[id]/play/route.ts",
    "app/community/dashboard/charts/TrendsSection.tsx",
    "app/community-view/[communityId]/charts/MemberTrendsSection.tsx",
    "app/api/community/dashboard/route.ts",
    "app/api/brand/dashboard/route.ts",
    "app/community/dashboard/charts/ContentSection.tsx",
    "app/community/dashboard/charts/DashboardCharts.tsx",
    "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
    "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
    "app/brand/dashboard/BrandOverviewSection.tsx",
    "app/community/dashboard/charts/CreatorsSection.tsx",
    "app/brand/dashboard/CreatorShareSection.tsx",
    "app/community/dashboard/page.tsx",
    "app/brand/dashboard/page.tsx",
    "app/brand/dashboard/BrandTopVideosSection.tsx",
    "app/brand/dashboard/LatestPostsSection.tsx",
    "app/brand/dashboard/BrandTopCreatorsSection.tsx",
    "components/community/CommunityRoadmapOverview.tsx",
    "components/community/EditorProductivitySection.tsx",
    "components/leaderboard/CreatorLeaderboard.tsx",
  ];

  const haystack = FILTER_SOURCES.map(readStripped).join("\n");

  it("names every block key in real code, not just in a comment", () => {
    for (const block of MEMBER_BLOCKS) {
      // The payload blocks are named literally by the route's `shows("<key>")`
      // calls; "course" is named by the `{ block: "course" }` guard options.
      const named =
        haystack.includes(`"${block.key}"`) || haystack.includes(`'${block.key}'`);
      expect(named, `block "${block.key}" is offered but no filter reads it`).toBe(
        true,
      );
    }
  });

  it("the settings card renders EXACTLY the shared list (no private fork)", () => {
    const card = readStripped("components/settings/MemberBlocksSettingsCard.tsx");
    // It must map over the shared list, never restate keys.
    expect(card.includes("MEMBER_BLOCKS.map")).toBe(true);
    for (const block of MEMBER_BLOCKS) {
      expect(
        card.includes(`"${block.key}"`),
        `card hardcodes block key "${block.key}" instead of deriving it`,
      ).toBe(false);
    }
  });

  it("MASTER-kind blocks are the only ones passed to the member-access gate", () => {
    const guardCallers = [
      "app/api/community/member/course/route.ts",
      "app/api/community/courses/lessons/[id]/play/route.ts",
      "app/api/community/courses/lessons/[id]/progress/route.ts",
      "app/api/community/courses/lessons/[id]/finish/route.ts",
      "app/api/community/member/recorded-calls/route.ts",
      "app/api/community/member/resources/route.ts",
      // The second Resources door. It served the same listFolderContents tree
      // ungated until 2026-08-28; both doors must stay in this sweep.
      "app/api/community/[communityId]/resources/route.ts",
      "app/api/community/[communityId]/members-view/route.ts",
    ]
      .map(readStripped)
      .join("\n");
    const payloadKeys = MEMBER_BLOCKS.filter((b) => b.kind === "payload").map(
      (b) => b.key,
    );
    for (const key of payloadKeys) {
      expect(
        guardCallers.includes(`block: "${key}"`),
        `payload-only block "${key}" must not gate a route through requireCommunityMember`,
      ).toBe(false);
    }
    const masterKeys = MEMBER_BLOCKS.filter((b) => b.kind === "master").map(
      (b) => b.key,
    );
    for (const key of masterKeys) {
      const gated =
        guardCallers.includes(`block: "${key}"`) ||
        guardCallers.includes(`"${key}"`);
      expect(
        gated,
        `master block "${key}" claims to take a feature out of effect but gates no route`,
      ).toBe(true);
    }
  });
});

describe("member-blocks — dashboard card inventory", () => {
  const GROUP_KEYS = new Set(
    MEMBER_BLOCKS.map((b) => b.parent).filter((p): p is NonNullable<typeof p> => !!p),
  );
  const leafKeys = MEMBER_BLOCKS.filter(
    (b) => b.placement !== "navbar" && !GROUP_KEYS.has(b.key as never),
  ).map((b) => b.key);

  it("every leaf dashboard card has an inventory row and a render marker", () => {
    const inventoried = DASHBOARD_CARD_INVENTORY.map((row) => row.key).sort();
    expect(inventoried).toEqual([...leafKeys].sort());
    for (const row of DASHBOARD_CARD_INVENTORY) {
      expect(MEMBER_BLOCK_KEYS.has(row.key)).toBe(true);
      expect(row.files.length).toBeGreaterThan(0);
      const found = row.files.some((rel) => {
        const src = readFileSync(path.join(ROOT, rel), "utf8");
        return (
          src.includes(`data-dashboard-card="${row.key}"`) ||
          src.includes(`cardKey="${row.key}"`) ||
          src.includes(`: "${row.key}"`)
        );
      });
      expect(found, `card "${row.key}" has no data-dashboard-card / cardKey marker`).toBe(
        true,
      );
    }
  });

  it("Course is navbar, not a dashboard card", () => {
    expect(NAVBAR_MEMBER_BLOCKS.map((b) => b.key)).toEqual([
      "course",
      "recorded-calls",
      "dashboard",
      "resources",
    ]);
    expect(DASHBOARD_TOP_LEVEL_BLOCKS.some((b) => b.key === "course")).toBe(false);
  });

  const DASHBOARD_RENDER_FILES = [
    "app/community-view/[communityId]/charts/MemberTrendsSection.tsx",
    "app/community/dashboard/charts/TrendsSection.tsx",
    "app/community/dashboard/charts/ContentSection.tsx",
    "app/community/dashboard/charts/CreatorsSection.tsx",
    "app/brand/dashboard/CreatorShareCard.tsx",
    "app/brand/dashboard/BrandTopVideosSection.tsx",
    "app/brand/dashboard/LatestPostsSection.tsx",
    "app/brand/dashboard/BrandTopCreatorsSection.tsx",
  ];

  it("fails if a dashboard ChartCard has no visibility flag", () => {
    const openTag = /<ChartCard\b[\s\S]*?>/g;
    for (const rel of DASHBOARD_RENDER_FILES) {
      const src = readFileSync(path.join(ROOT, rel), "utf8");
      const tags = src.match(openTag) ?? [];
      expect(tags.length, `${rel} should mount at least one ChartCard`).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(
          /cardKey=/.test(tag),
          `${rel} has a ChartCard with no cardKey:\n${tag.slice(0, 180)}`,
        ).toBe(true);
      }
    }
  });
});

// ── The type-level pin: MemberBlockKey and the list can never disagree. ────
describe("member-blocks — type-level", () => {
  it("every runtime key is assignable to MemberBlockKey", () => {
    const keys: MemberBlockKey[] = MEMBER_BLOCKS.map((b) => b.key);
    expect(keys.length).toBe(MEMBER_BLOCKS.length);
  });
});
