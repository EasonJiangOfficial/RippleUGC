// @vitest-environment jsdom
/**
 * Alerts messaging-surface CONTRACT guard (lane B, finding 2).
 *
 * THE FORK IT RETIRES: components/alerts/AlertsDiscordCard rendered the shared
 * <MessagingSettingsCard /> on the BRAND lens, but a hand-rolled <GlassCard>
 * with a MessageSquare glyph, an <h2>Discord</h2> and bespoke copy on the
 * COMMUNITY lens. Same job, two different-looking products.
 *
 * THE CONTRACT NOW PINNED — and it is deliberately NOT "the two lenses are
 * identical":
 *
 *   CHROME IS SHARED. One component, one shell, one heading, one glyph. The
 *   two lenses' markup must diff clean once the integration cards and the
 *   intro sentence (the sanctioned copy seam) are removed.
 *
 *   THE INTEGRATION LIST IS PER-LENS, and community is DISCORD-ONLY. This is
 *   the correction to the first attempt at this fix, which gave community the
 *   Slack card too. Slack (like every one of these cards) is served by
 *   endpoints guarded by `requireBrandSession()`, which PREFERS a BRAND
 *   membership (lib/brand-auth.ts), and whose OAuth callback redirects to
 *   /brand/settings. A dual brand+community leader would therefore have been
 *   reading and writing their BRAND org's Slack connection from a COMMUNITY
 *   page. Community also consumes no Slack anywhere. Those two premises are
 *   pinned from source below so this exclusion cannot quietly lose its reason.
 *
 * WHY THIS GUARD CAN ACTUALLY FAIL:
 *  - The BRAND list is derived from the `MessagingPlatform` union in
 *    lib/approval/messaging-types.ts, so a third platform goes red until brand
 *    renders it and someone rules on community.
 *  - The RENDERED integrations are compared against the exported
 *    MESSAGING_PLATFORMS_BY_LENS map, so the components and the policy cannot
 *    drift apart.
 *  - The community exclusion is asserted directly, so widening the map back to
 *    Slack fails here.
 *  - Chrome parity is a real markup DIFF of the two rendered lenses.
 *
 * NOT pinned here (it is a different file's job): the community lens' COPY,
 * which must not promise Slack or held posts — see
 * components/brand/messaging/__tests__/MessagingSettingsCard.lens.test.tsx.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/components/brand/messaging/MessagingIntegrationCard", () => ({
  MessagingIntegrationCard: ({ platform }: { platform: string }) => (
    <div data-testid={`integration-${platform}`} />
  ),
}));
// Neighbours of the messaging card — mocked to IDENTICAL markers for both
// lenses so any markup difference the chrome diff finds comes from the
// messaging card itself. Their own wiring is covered by
// AlertsDiscordCard.test.tsx.
vi.mock("@/components/alerts/AlertsDigestToggle", () => ({
  AlertsDigestToggle: () => <div data-testid="alerts-digest-toggle" />,
}));
vi.mock("@/components/alerts/AlertRoutingMatrix", () => ({
  AlertRoutingMatrix: () => <div data-testid="alert-routing-matrix" />,
}));
vi.mock("@/components/alerts/DiscordTrendingFeedSettings", () => ({
  DiscordTrendingFeedSettings: () => <div data-testid="discord-trending-feed-settings" />,
}));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { AlertsDiscordCard } from "@/components/alerts/AlertsDiscordCard";
import type { AlertsVariant } from "@/components/alerts/useUnreadAlerts";
import { MESSAGING_PLATFORMS_BY_LENS } from "@/lib/approval/messaging-types";

const ALERTS_CARD_PATH = "components/alerts/AlertsDiscordCard.tsx";
const MESSAGING_TYPES_PATH = "lib/approval/messaging-types.ts";
const BRAND_AUTH_PATH = "lib/brand-auth.ts";
const SLACK_CALLBACK_PATH = "app/api/oauth/slack/callback/route.ts";
const MESSAGING_ROUTE_FILES = [
  "app/api/brand/messaging/[platform]/channels/route.ts",
  "app/api/brand/messaging/[platform]/available-channels/route.ts",
  "app/api/brand/messaging/[platform]/feedback-channel/route.ts",
  "app/api/oauth/discord/route.ts",
  "app/api/oauth/slack/route.ts",
] as const;

function read(relPath: string): string {
  return readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

/** Strip block and line comments so comment prose can never satisfy a match. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** DERIVED — every platform the app supports, from the union that types them. */
const ALL_PLATFORMS: readonly string[] = (() => {
  const src = stripComments(read(MESSAGING_TYPES_PATH));
  const decl = /export type MessagingPlatform\s*=\s*([^;]+);/.exec(src);
  if (!decl) {
    throw new Error(
      `Could not find the MessagingPlatform union in ${MESSAGING_TYPES_PATH} — this guard's derivation is broken, fix it rather than deleting it.`,
    );
  }
  return [...decl[1].matchAll(/"([A-Z]+)"/g)].map((m) => m[1]);
})();

const VARIANTS: readonly AlertsVariant[] = ["brand", "community"];

function renderVariant(variant: AlertsVariant): HTMLElement {
  const { container } = render(<AlertsDiscordCard variant={variant} />);
  return container;
}

function mountedPlatforms(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("[data-testid^='integration-']"))
    .map((el) => el.getAttribute("data-testid")?.replace("integration-", "") ?? "")
    .sort();
}

/**
 * Rendered markup minus the two sanctioned per-lens seams: the integration
 * cards themselves (the allowlist) and the intro <p> (the copy). Everything
 * that survives is CHROME and must be identical.
 */
function chrome(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  for (const el of Array.from(
    clone.querySelectorAll("[data-testid^='integration-']"),
  )) {
    el.remove();
  }
  for (const p of Array.from(clone.querySelectorAll("p"))) p.remove();
  // Third sanctioned seam: the trending-drops feed card is brand-only. A
  // community edits that row from Settings > Inspo channel instead.
  clone.querySelector("[data-testid='discord-trending-feed-settings']")?.remove();
  return clone.innerHTML;
}

beforeEach(() => {
  cleanup();
});

describe("Alerts messaging card — the allowlist is live, not decorative", () => {
  it("derives every supported platform from the MessagingPlatform union", () => {
    expect(ALL_PLATFORMS).toContain("DISCORD");
    expect(ALL_PLATFORMS).toContain("SLACK");
    expect(ALL_PLATFORMS.length).toBeGreaterThan(1);
  });

  it("the BRAND lens is allowed every platform the app supports", () => {
    expect(
      [...MESSAGING_PLATFORMS_BY_LENS.brand].sort(),
      "a platform exists that the brand messaging card does not offer — either add it to the brand allowlist or explain the exclusion here.",
    ).toEqual([...ALL_PLATFORMS].sort());
  });

  it("the COMMUNITY lens is Discord-only — never Slack", () => {
    expect(MESSAGING_PLATFORMS_BY_LENS.community).toContain("DISCORD");
    expect(
      MESSAGING_PLATFORMS_BY_LENS.community,
      "the community lens has been given Slack again. Its endpoints resolve through requireBrandSession(), which PREFERS a brand membership, so a dual brand+community leader would read and mutate their BRAND org's Slack connection from a COMMUNITY page. Route it through requireCommunityLeader() first.",
    ).not.toContain("SLACK");
  });

  it("every allowlisted platform is a real platform", () => {
    for (const lens of ["brand", "community"] as const) {
      for (const platform of MESSAGING_PLATFORMS_BY_LENS[lens]) {
        expect(ALL_PLATFORMS).toContain(platform);
      }
      expect(MESSAGING_PLATFORMS_BY_LENS[lens].length).toBeGreaterThan(0);
    }
  });
});

describe("Alerts messaging card — each lens mounts exactly its allowlist", () => {
  it.each(VARIANTS)("%s lens renders its allowlisted integrations and no others", (variant) => {
    const mounted = mountedPlatforms(renderVariant(variant));
    const allowed = [...MESSAGING_PLATFORMS_BY_LENS[variant]].sort();

    expect(
      mounted,
      `the ${variant} lens mounts [${mounted.join(", ")}] but its allowlist is [${allowed.join(", ")}] — MessagingSettingsCard must render exactly MESSAGING_PLATFORMS_BY_LENS[lens].`,
    ).toEqual(allowed);
  });

  it("the community lens renders no Slack connect surface at all", () => {
    const mounted = mountedPlatforms(renderVariant("community"));
    expect(mounted).not.toContain("SLACK");
  });
});

describe("Alerts messaging card — the trending-drops feed card is brand-only", () => {
  it("brand mounts it; community does not (its home is Settings > Inspo channel)", () => {
    expect(
      renderVariant("brand").querySelector("[data-testid='discord-trending-feed-settings']"),
    ).not.toBeNull();
    cleanup();
    expect(
      renderVariant("community").querySelector("[data-testid='discord-trending-feed-settings']"),
      "the community Alerts page shows the trending feed card again. It edits the same row as Settings > Inspo channel, through the brand-preferred requireBrandSession route.",
    ).toBeNull();
  });
});

describe("Alerts messaging card — the two lenses share identical chrome", () => {
  it("brand and community render byte-identical markup apart from the integrations and the intro copy", () => {
    const brand = chrome(renderVariant("brand"));
    cleanup();
    const community = chrome(renderVariant("community"));

    expect(
      community,
      "the community lens has forked the messaging card's chrome again (shell, heading, glyph, or layout). Both lenses must render the SAME <MessagingSettingsCard />; only the platform allowlist and the intro sentence may differ.",
    ).toBe(brand);
  });

  it("the chrome that is being compared is not empty (the diff has something to say)", () => {
    const markup = chrome(renderVariant("brand"));
    expect(markup.length).toBeGreaterThan(100);
    expect(markup).toMatch(/Messaging Integrations/);
  });
});

describe("Alerts messaging card — the community Discord-only FORK stays gone", () => {
  it("AlertsDiscordCard hand-rolls nothing and branches on nothing", () => {
    const src = stripComments(read(ALERTS_CARD_PATH));
    expect(src).not.toMatch(/MessagingIntegrationCard/);
    expect(src).not.toMatch(/<GlassCard/);
    expect(src).toMatch(/<MessagingSettingsCard\b/);
    // Exactly one MessagingSettingsCard element — not one per lens.
    expect(src.match(/<MessagingSettingsCard\b/g)).toHaveLength(1);
    // No `variant === "brand" ? … : …` chrome switch anywhere in the file.
    expect(
      src,
      "AlertsDiscordCard is branching on the variant again — the lens is a prop on the shared card, not a fork.",
    ).not.toMatch(/variant\s*===\s*"brand"\s*\?/);
  });
});

describe("Alerts messaging card — WHY community is Discord-only (premises pinned)", () => {
  it.each(MESSAGING_ROUTE_FILES)(
    "%s is BRAND-scoped: it resolves the caller with requireBrandSession",
    (relPath) => {
      const src = stripComments(read(relPath));
      expect(
        src,
        `${relPath} no longer uses requireBrandSession. If it became community-scoped, revisit MESSAGING_PLATFORMS_BY_LENS — the community allowlist is narrow precisely because these routes are brand-preferring.`,
      ).toMatch(/requireBrandSession\(\)/);
    },
  );

  it("requireBrandSession still PREFERS a brand membership over a community one", () => {
    const src = stripComments(read(BRAND_AUTH_PATH));
    expect(
      src,
      "lib/brand-auth.ts no longer prefers a non-COMMUNITY membership. That preference is the reason the community lens must not operate these brand-scoped integrations — re-derive the allowlist if it has genuinely changed.",
    ).toMatch(/orgType\s*!==\s*COMMUNITY_ORG_TYPE/);
  });

  it("the Slack OAuth callback still returns the user to a BRAND destination", () => {
    const src = stripComments(read(SLACK_CALLBACK_PATH));
    expect(
      src,
      "app/api/oauth/slack/callback no longer redirects to /brand/... — if Slack became lens-aware, the community exclusion can be revisited.",
    ).toMatch(/\/brand\/settings/);
  });

  it("no community alerts consumer reads a Slack connection (the dead-end half)", () => {
    for (const relPath of [
      "components/alerts/AlertRoutingMatrix.tsx",
      "components/alerts/AlertsDigestToggle.tsx",
    ]) {
      const src = stripComments(read(relPath));
      expect(
        src,
        `${relPath} now talks to Slack — the "community Slack would route nothing" half of the exclusion no longer holds, so re-decide the allowlist.`,
      ).not.toMatch(/slack/i);
    }
  });
});
