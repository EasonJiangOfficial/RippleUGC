// @vitest-environment jsdom
/**
 * AlertsDiscordCard composition test: confirms the brand/community-WIDE
 * "Daily Discord digest" bulk toggle (AlertsDigestToggle) is actually wired
 * into the Discord section for BOTH the brand and community variants — the
 * deliverable is one shared control on the surface both /brand/alerts and
 * /community/alerts render (they share AlertsPageClient).
 *
 * Heavy neighbor cards (MessagingSettingsCard, MessagingIntegrationCard,
 * AlertRoutingMatrix) are mocked to markers — they're exercised by their own
 * suites and by AlertsPageClient.test.tsx; this test only asserts
 * composition/wiring. AlertsDigestToggle itself is NOT mocked — its own
 * fetch/toggle behavior is covered by AlertsDigestToggle.test.tsx.
 *
 * PARITY (2026-08): the community lens used to render a BESPOKE GlassCard with
 * only <MessagingIntegrationCard platform="DISCORD" /> — its own glyph, its own
 * heading, its own copy. It now renders the SAME shared MessagingSettingsCard
 * as the brand lens, with the lens passed down; the CHROME is one component and
 * only the platform ALLOWLIST differs (community stays Discord-only, because
 * these endpoints are brand-scoped — see MESSAGING_PLATFORMS_BY_LENS). The old
 * "community renders the integration card directly" assertion is INVERTED
 * below rather than deleted: the bespoke fork must stay gone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/brand/messaging/MessagingSettingsCard", () => ({
  MessagingSettingsCard: () => <div data-testid="messaging-settings-card" />,
}));
vi.mock("@/components/brand/messaging/MessagingIntegrationCard", () => ({
  MessagingIntegrationCard: () => (
    <div data-testid="messaging-integration-card" />
  ),
}));
vi.mock("@/components/alerts/AlertRoutingMatrix", () => ({
  AlertRoutingMatrix: () => <div data-testid="alert-routing-matrix" />,
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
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

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ enabledCount: 5, totalCount: 5 }),
  });
});

describe("AlertsDiscordCard · brand variant", () => {
  it("renders MessagingSettingsCard, the digest bulk toggle, and AlertRoutingMatrix", async () => {
    render(<AlertsDiscordCard variant="brand" />);
    expect(screen.getByTestId("messaging-settings-card")).toBeTruthy();
    expect(await screen.findByTestId("alerts-digest-toggle")).toBeTruthy();
    expect(screen.getByTestId("alert-routing-matrix")).toBeTruthy();
    // Fetches the org-kind-agnostic bulk endpoint — not the per-creator route.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/brand/alerts/digest"),
    );
  });
});

describe("AlertsDiscordCard · community variant", () => {
  it("renders the SAME shared MessagingSettingsCard as the brand lens (not the retired Discord-only fork)", async () => {
    render(<AlertsDiscordCard variant="community" />);
    expect(screen.getByTestId("messaging-settings-card")).toBeTruthy();
    // INVERTED: this used to assert `messaging-integration-card`, i.e. the
    // bespoke community GlassCard that mounted the Discord integration
    // directly. The shared card owns the integration list now (Discord-only on
    // this lens), so a bare integration card here means the fork came back.
    expect(screen.queryByTestId("messaging-integration-card")).toBeNull();
    expect(await screen.findByTestId("alerts-digest-toggle")).toBeTruthy();
    expect(screen.getByTestId("alert-routing-matrix")).toBeTruthy();
    // Workspace-aware: the community variant hits the COMMUNITY bulk endpoint
    // (requireCommunityLeader), never the brand-preferred one — a dual
    // brand+community leader must act on their community org here.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/community/alerts/digest"),
    );
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).not.toBe("/api/brand/alerts/digest");
    }
  });
});
