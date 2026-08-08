// @vitest-environment jsdom
/**
 * MessagingSettingsCard PER-LENS guard: what each org lens is offered, and what
 * each lens is TOLD.
 *
 * Companion to components/alerts/__tests__/AlertsDiscordCard.parity.test.tsx,
 * which pins that the two lenses share one shell. This file renders the REAL
 * integration cards (not markers) so the words a community leader actually
 * reads are under test.
 *
 * TWO THINGS ARE WRONG ON A COMMUNITY SURFACE:
 *  - naming SLACK. Community is Discord-only (MESSAGING_PLATFORMS_BY_LENS): the
 *    endpoints are `requireBrandSession()`-guarded and brand-preferring, so a
 *    dual brand+community leader operating Slack here would be editing their
 *    BRAND org. Copy that offers Slack advertises a control that must not
 *    exist.
 *  - naming HELD POSTS / Approve / Reject. A COMMUNITY org is metrics-only —
 *    it has no Post Approval card (components/settings/CommunitySettingsSections)
 *    and no approval queue at all — so that wording describes a feature the
 *    reader does not have. This copy appears in TWO places (the section intro
 *    and each integration card's purpose blurb); rendering the real subtree is
 *    what catches the second one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MessagingSettingsCard } from "@/components/brand/messaging/MessagingSettingsCard";
import { ToastProvider } from "@/lib/toast-context";
import {
  MESSAGING_PLATFORMS_BY_LENS,
  type MessagingLens,
} from "@/lib/approval/messaging-types";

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

const fetchMock = vi.fn();

function jsonRes(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  // Disconnected workspace — the state a community leader lands on, and the one
  // that renders the connect CTA whose label names the platform.
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith("/channels")) {
      return jsonRes({ connected: false, creators: [], mappings: [] });
    }
    if (String(url).endsWith("/available-channels")) {
      return jsonRes({ connected: false, channels: [] });
    }
    if (String(url).endsWith("/feedback-channel")) {
      return jsonRes({
        connected: false,
        feedbackChannelId: null,
        feedbackChannelName: null,
      });
    }
    if (String(url).includes("/manual")) {
      return jsonRes({ configured: false, inviteUrl: null, connection: null });
    }
    return jsonRes({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderLens(lens: MessagingLens): Promise<HTMLElement> {
  const { container } = render(
    <ToastProvider>
      <MessagingSettingsCard lens={lens} />
    </ToastProvider>,
  );
  // Every integration card starts in a loading state; wait for the first
  // connect CTA so the copy under test is actually mounted.
  await waitFor(() =>
    expect(
      container.querySelectorAll("[data-testid^='connect-']").length,
    ).toBeGreaterThan(0),
  );
  return container;
}

describe("MessagingSettingsCard · the lens decides the integration list", () => {
  it("brand offers a connect control for every brand-allowlisted platform", async () => {
    await renderLens("brand");
    for (const platform of MESSAGING_PLATFORMS_BY_LENS.brand) {
      expect(
        screen.getByTestId(`connect-${platform.toLowerCase()}`),
      ).toBeTruthy();
    }
  });

  it("community offers Discord and NO Slack connect control", async () => {
    await renderLens("community");
    expect(screen.getByTestId("connect-discord")).toBeTruthy();
    expect(
      screen.queryByTestId("connect-slack"),
      "the community lens is offering a Slack connect button — that OAuth flow is brand-scoped (requireBrandSession + a /brand/settings callback), so it would attach a Slack workspace to the wrong org.",
    ).toBeNull();
  });

  it("no rendered link on the community lens points at the Slack OAuth start", async () => {
    const container = await renderLens("community");
    for (const a of Array.from(container.querySelectorAll("a"))) {
      expect(a.getAttribute("href") ?? "").not.toMatch(/slack/i);
    }
  });
});

describe("MessagingSettingsCard · the lens decides the copy", () => {
  it("the community lens never says Slack", async () => {
    const container = await renderLens("community");
    expect(
      container.textContent ?? "",
      "the community messaging card mentions Slack, but the community lens cannot connect Slack — the copy is promising a control that is not there.",
    ).not.toMatch(/slack/i);
  });

  it("the community lens never promises held posts or Approve / Reject", async () => {
    const container = await renderLens("community");
    const text = container.textContent ?? "";
    expect(
      text,
      "the community messaging card promises held posts / approvals. A COMMUNITY org is metrics-only and has no approval queue.",
    ).not.toMatch(/held post|approve|reject|approval/i);
  });

  it("the brand lens still says all of it — this is a per-lens seam, not a deletion", async () => {
    const container = await renderLens("brand");
    const text = container.textContent ?? "";
    expect(text).toMatch(/slack/i);
    expect(text).toMatch(/held posts/i);
    expect(text).toMatch(/approve/i);
  });

  it("the shared heading is NOT per-lens", async () => {
    const brand = await renderLens("brand");
    expect(brand.textContent ?? "").toMatch(/Messaging Integrations/);
    cleanup();
    const community = await renderLens("community");
    expect(community.textContent ?? "").toMatch(/Messaging Integrations/);
  });
});
