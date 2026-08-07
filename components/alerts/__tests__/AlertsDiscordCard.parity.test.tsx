// @vitest-environment jsdom
/**
 * Alerts messaging-surface PARITY guard (lane B, finding 2).
 *
 * THE FORK: components/alerts/AlertsDiscordCard rendered the shared
 * <MessagingSettingsCard /> (Discord + Slack, "Messaging Integrations" heading,
 * Plug glyph) on the BRAND lens, but a hand-rolled <GlassCard> with a
 * MessageSquare glyph, an <h2>Discord</h2>, and ONLY
 * <MessagingIntegrationCard platform="DISCORD" /> on the COMMUNITY lens. So the
 * two lenses had different chrome AND community leaders could not reach Slack.
 *
 * WHY SLACK IS NOT WITHHELD (checked, not assumed): every endpoint behind these
 * cards — /api/brand/messaging/[platform]/{channels,available-channels,
 * feedback-channel} and /api/oauth/{discord,slack} — resolves the caller with
 * the SAME `requireBrandSession` for both platforms and none of them call
 * `blockIfCommunityOrg`. `requireBrandSession` is `requireOrgSession()` with no
 * org-kind filter, so a COMMUNITY org resolves there exactly as it already did
 * for the Discord card this lens always rendered. Nothing 403s Slack for a
 * community leader that would not equally 403 Discord. The route-guard half of
 * that claim is pinned below so it cannot silently stop being true.
 *
 * WHY THIS GUARD CAN ACTUALLY FAIL:
 *  - The platform list is DERIVED from the `MessagingPlatform` union in
 *    lib/approval/messaging-types.ts, not hardcoded — add a third platform and
 *    the "both lenses mount every platform" test goes red until the shared card
 *    mounts it.
 *  - Chrome parity is asserted by DIFFING the rendered markup of the two
 *    lenses (minus the one deliberate seam, the intro <p>), so any re-fork of
 *    the heading, icon, shell, or integration list fails immediately.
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

const ALERTS_CARD_PATH = "components/alerts/AlertsDiscordCard.tsx";
const MESSAGING_TYPES_PATH = "lib/approval/messaging-types.ts";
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

/** DERIVED platform list — the union that types MessagingIntegrationCard. */
const PLATFORMS: readonly string[] = (() => {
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

/** Rendered markup minus the intro <p> — the one deliberate per-lens seam. */
function chrome(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  for (const p of Array.from(clone.querySelectorAll("p"))) p.remove();
  return clone.innerHTML;
}

function renderVariant(variant: AlertsVariant): HTMLElement {
  const { container } = render(<AlertsDiscordCard variant={variant} />);
  return container;
}

beforeEach(() => {
  cleanup();
});

describe("Alerts messaging card — derivation is live", () => {
  it("derives at least Discord and Slack from the MessagingPlatform union", () => {
    expect(PLATFORMS).toContain("DISCORD");
    expect(PLATFORMS).toContain("SLACK");
    expect(PLATFORMS.length).toBeGreaterThan(1);
  });
});

describe("Alerts messaging card — both lenses mount every platform", () => {
  it.each(VARIANTS)("%s lens mounts an integration card for every platform", (variant) => {
    const container = renderVariant(variant);
    const mounted = Array.from(
      container.querySelectorAll("[data-testid^='integration-']"),
    ).map((el) => el.getAttribute("data-testid")?.replace("integration-", ""));

    expect(
      [...mounted].sort(),
      `the ${variant} lens mounts [${mounted.join(", ")}] but the app supports [${PLATFORMS.join(", ")}] — the alerts messaging card must offer both lenses the same integrations.`,
    ).toEqual([...PLATFORMS].sort());
  });
});

describe("Alerts messaging card — the two lenses share identical chrome", () => {
  it("brand and community render byte-identical markup apart from the intro copy", () => {
    const brand = chrome(renderVariant("brand"));
    cleanup();
    const community = chrome(renderVariant("community"));

    expect(
      community,
      "the community lens has forked the messaging card's chrome again (heading, icon, shell, or integration list). Both lenses must render the SAME <MessagingSettingsCard />; only its `description` may differ.",
    ).toBe(brand);
  });

  it("the intro copy IS allowed to differ — and does, because community orgs have no held posts", () => {
    const brandText = renderVariant("brand").querySelector("p")?.textContent ?? "";
    cleanup();
    const communityText =
      renderVariant("community").querySelector("p")?.textContent ?? "";

    expect(brandText.length).toBeGreaterThan(0);
    expect(communityText.length).toBeGreaterThan(0);
    expect(communityText).not.toBe(brandText);
    // The brand wording names the feature a COMMUNITY org does not have.
    expect(brandText).toMatch(/held posts/i);
    expect(communityText).not.toMatch(/held posts/i);
  });
});

describe("Alerts messaging card — the community Discord-only fork stays gone", () => {
  it("AlertsDiscordCard no longer hand-rolls a card or mounts a single integration", () => {
    const src = stripComments(read(ALERTS_CARD_PATH));
    expect(src).not.toMatch(/MessagingIntegrationCard/);
    expect(src).not.toMatch(/<GlassCard/);
    expect(src).toMatch(/<MessagingSettingsCard\b/);
    // Exactly one MessagingSettingsCard element — not one per lens.
    expect(src.match(/<MessagingSettingsCard\b/g)).toHaveLength(1);
  });
});

describe("Alerts messaging card — Slack is not community-gated server-side", () => {
  it.each(MESSAGING_ROUTE_FILES)(
    "%s guards with requireBrandSession and adds no community block",
    (relPath) => {
      const src = stripComments(read(relPath));
      expect(
        src,
        `${relPath} no longer uses requireBrandSession — re-check whether the community lens may still show these integrations.`,
      ).toMatch(/requireBrandSession\(\)/);
      expect(
        src,
        `${relPath} now blocks COMMUNITY orgs. The alerts page shows this integration to community leaders, so it would 403 — either drop the block or stop surfacing the card.`,
      ).not.toMatch(/blockIfCommunityOrg|assertCommunityAllowed/);
    },
  );

  it("neither platform gets a guard the other does not (one route file serves both)", () => {
    // The [platform] routes are literally shared, so a Slack-only or
    // Discord-only guard could only appear as a platform-keyed early return.
    for (const relPath of MESSAGING_ROUTE_FILES.filter((f) =>
      f.includes("[platform]"),
    )) {
      const src = stripComments(read(relPath));
      expect(src).not.toMatch(/platform === "SLACK"[\s\S]{0,200}?status: 40[13]/);
      expect(src).not.toMatch(/platform === "DISCORD"[\s\S]{0,200}?status: 40[13]/);
    }
  });
});
