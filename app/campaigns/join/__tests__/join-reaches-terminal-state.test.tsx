// @vitest-environment jsdom
/**
 * The join wizard must always reach a TERMINAL state.
 *
 * Regression guard for the "Loading the campaign…" infinite spinner: the entry
 * preview effect carried BOTH a `startedRef` run-once guard AND an unmount
 * `cancelled` flag. Under React's development double-invoke (mount → cleanup →
 * mount) those two contradict each other — the cleanup of the first mount set
 * `cancelled`, and the second mount's `startedRef` short-circuit meant no second
 * attempt ever ran. The one in-flight preview then hit `if (cancelled) return;`
 * and set no phase at all, so the page span forever with no error and no wizard.
 *
 * These tests render under <StrictMode> ON PURPOSE, because that is the only
 * way to exercise the double-invoke that produced the defect. Both the SUCCESS
 * and the FAILURE path are pinned: a load that fails must land on the error
 * screen with a retry, never on the loader.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode } from "react";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            ...rest
          } = props;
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import JoinCampaignWizardPage from "@/app/campaigns/join/page";

const PREVIEW_BODY = {
  id: "master-b",
  name: "Solo Run",
  color: "#2563eb",
  brandId: null,
  description: "desc",
  defaultHashtags: "#seed",
  dailyVideos: 2,
  paymentPerVideo: 10,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmMinViews: null,
};

beforeEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/campaigns/join?master=master-b");
});

const loaderText = () => screen.queryByText(/Loading the UGC deal/i);

describe("JoinCampaignWizard · always reaches a terminal state", () => {
  it("a FAILED preview shows the error screen with a retry, not an endless loader", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    );

    render(
      <StrictMode>
        <JoinCampaignWizardPage />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Couldn't join/i)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
    expect(loaderText()).toBeNull();
  });

  it("a MISSING ?master shows the error screen instead of loading forever", async () => {
    window.history.replaceState({}, "", "/campaigns/join");
    vi.stubGlobal("fetch", vi.fn() as unknown as typeof fetch);

    render(
      <StrictMode>
        <JoinCampaignWizardPage />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/No UGC deal was specified to join/i),
      ).toBeTruthy();
    });
    expect(loaderText()).toBeNull();
  });

  it("a SUCCESSFUL preview opens the wizard instead of loading forever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => PREVIEW_BODY,
      })) as unknown as typeof fetch,
    );

    render(
      <StrictMode>
        <JoinCampaignWizardPage />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(loaderText()).toBeNull();
    });
    // Spec change 2026-10-21: the wizard opens on name & color now that the
    // "Normal or boosted" step is gone.
    expect(
      screen.getAllByText(/Step 1/i).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/Choose your UGC Deal type/i)).toBeNull();
  });
});
