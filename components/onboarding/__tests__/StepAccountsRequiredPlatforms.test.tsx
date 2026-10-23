// @vitest-environment jsdom
/**
 * StepAccounts (onboarding connect step) — required-platforms banner (owner
 * request 2026-07-22). VISIBILITY-ONLY: connecting stays fully optional here
 * (same as the pre-existing "Skip for now" primary action) — this only adds a
 * warning, never a block, mirroring the join wizard's own "optional" pattern.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const cache = new Map<PropertyKey, React.FC<{ children?: React.ReactNode }>>();
  return {
    motion: new Proxy(
      {},
      {
        get: (_target, key) => {
          let comp = cache.get(key);
          if (!comp) {
            comp = ({ children }: { children?: React.ReactNode }) =>
              ReactMod.createElement("div", {}, children);
            cache.set(key, comp);
          }
          return comp;
        },
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { StepAccounts } from "@/components/onboarding/StepAccounts";

type StepProps = React.ComponentProps<typeof StepAccounts>;

function campaignWith(requiredPlatforms: string[]) {
  return { id: "camp_1", name: "Test Campaign", requiredPlatforms } as unknown as StepProps["campaign"];
}

function installFetch(connectedAccounts: { id: string; platform: string; username: string }[]) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/accounts/sync-from-pfm")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns/")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ connectedAccounts }),
      } as unknown as Response);
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("StepAccounts · required platforms banner", () => {
  it("renders nothing when the campaign has no required platforms", async () => {
    installFetch([]);
    render(
      <StepAccounts campaign={campaignWith([])} onNext={() => {}} onBack={() => {}} />,
    );
    await waitFor(() => expect(screen.getByText("Instagram")).toBeInTheDocument());
    expect(screen.queryByTestId("required-platforms-banner")).toBeNull();
  });

  it("lists required platforms and warns about the ones not yet connected", async () => {
    installFetch([]);
    render(
      <StepAccounts
        campaign={campaignWith(["INSTAGRAM", "YOUTUBE"])}
        onNext={() => {}}
        onBack={() => {}}
      />,
    );

    const banner = await screen.findByTestId("required-platforms-banner");
    expect(banner).toHaveTextContent("Instagram");
    expect(banner).toHaveTextContent("YouTube");

    const missing = await screen.findByTestId("required-platforms-missing");
    expect(missing).toHaveTextContent("Instagram");
    expect(missing).toHaveTextContent("YouTube");
  });

  it("does not warn about a required platform that is already connected", async () => {
    installFetch([{ id: "a1", platform: "INSTAGRAM", username: "creator1" }]);
    render(
      <StepAccounts
        campaign={campaignWith(["INSTAGRAM"])}
        onNext={() => {}}
        onBack={() => {}}
      />,
    );

    await screen.findByTestId("required-platforms-banner");
    await waitFor(() =>
      expect(screen.queryByTestId("required-platforms-missing")).toBeNull(),
    );
  });

  it("never disables Continue/Skip — connecting stays optional (matches the wizard's existing pattern)", async () => {
    installFetch([]);
    render(
      <StepAccounts
        campaign={campaignWith(["INSTAGRAM", "TIKTOK"])}
        onNext={() => {}}
        onBack={() => {}}
      />,
    );

    await screen.findByTestId("required-platforms-banner");
    const primary = screen.getByRole("button", { name: /skip for now/i });
    expect(primary).not.toBeDisabled();
  });

  it("renders Instagram, TikTok, Facebook, and YouTube connect cards", async () => {
    installFetch([]);
    render(
      <StepAccounts campaign={campaignWith([])} onNext={() => {}} onBack={() => {}} />,
    );

    expect(
      await screen.findByRole("button", { name: /Connect Instagram/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect Facebook/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect YouTube/i }),
    ).toBeInTheDocument();
  });

  it("deal copy lists all four platforms and does not say campaign", async () => {
    installFetch([]);
    render(
      <StepAccounts campaign={campaignWith([])} onNext={() => {}} onBack={() => {}} />,
    );

    expect(
      await screen.findByText(
        /Link the Instagram, TikTok, Facebook, and YouTube accounts this deal posts to/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Link the Instagram and TikTok accounts this campaign posts to/i),
    ).toBeNull();
  });

  it("a required YouTube is connectable here, with no 'isnt connectable on this step' aside", async () => {
    installFetch([]);
    render(
      <StepAccounts
        campaign={campaignWith(["YOUTUBE"])}
        onNext={() => {}}
        onBack={() => {}}
      />,
    );

    const missing = await screen.findByTestId("required-platforms-missing");
    expect(missing).toHaveTextContent("YouTube");
    expect(missing).not.toHaveTextContent("isn't connectable on this step");
    expect(
      screen.getByRole("button", { name: /Connect YouTube/i }),
    ).toBeInTheDocument();
  });
});
