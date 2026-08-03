// @vitest-environment jsdom
/**
 * The composer's reference picker must be usable by a creator with SEVERAL
 * campaigns — the case the single-campaign auto-select hides.
 *
 * The Plan path is [reference, caption, hashtags, platforms, schedule]
 * (PLAN_STEPS, lib/planner/composer-steps.ts). The picker opens from step ①;
 * the campaign `<select>` is rendered by the platforms step, ④. So when the
 * picker mounts, `campaignId` is still "" for anyone with 2+ campaigns, and the
 * two campaign-scoped tabs the owner asked for can only say "No campaign picked
 * yet". With exactly one campaign the auto-select has already run, which is why
 * the defect is invisible in a one-campaign account — hence three here.
 *
 * The contract this pins: the composer hands the picker its campaign list and
 * the setter, so the choice can be made where it is needed, and the tab then
 * loads the chosen campaign's videos WITHOUT leaving the picker.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import type { ComposerCampaign } from "@/components/posts/composer/NewVideoComposer";
import { ToastProvider } from "@/lib/toast-context";

const THREE_CAMPAIGNS: ReadonlyArray<ComposerCampaign> = [
  { id: "camp-1", name: "Summer drops", connectedAccounts: [] },
  { id: "camp-2", name: "Gym reels", connectedAccounts: [] },
  { id: "camp-3", name: "Recipe shorts", connectedAccounts: [] },
];

let fetchMock: ReturnType<typeof vi.fn>;

/** The composer reads bodies through `safeJson` (res.text()), the picker
 *  through res.json() — so every stub answers both. */
function ok(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  } as Response;
}

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/posts/draft")) return ok({ id: "post-1" });
    if (url.includes("/inspiration/niche-videos")) {
      return ok({ niche: null, items: [], nextCursor: null });
    }
    if (url.includes("/api/inspiration/videos")) {
      return ok({ items: [], nextCursor: null });
    }
    if (url.includes("/inspiration")) return ok({ sources: [] });
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function urls(): string[] {
  return fetchMock.mock.calls.map(([u]) => String(u));
}

async function openPickerOnPlanPath(campaigns: ReadonlyArray<ComposerCampaign>) {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <NewVideoComposer
        campaigns={campaigns}
        onCreated={() => {}}
        onConnectAccounts={() => {}}
      />
    </ToastProvider>,
  );

  await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
  await user.click(screen.getByRole("button", { name: /Choose a reference video/i }));
  return user;
}

describe("NewVideoComposer — the picker's campaign tabs with several campaigns", () => {
  it("lets the campaign be chosen from the picker and loads that campaign's videos", async () => {
    const user = await openPickerOnPlanPath(THREE_CAMPAIGNS);

    await user.click(await screen.findByRole("tab", { name: "This campaign" }));
    // The step-4 select is nowhere near — this is the only campaign control
    // on screen while the slideout is up.
    expect(document.getElementById("composer-campaign")).toBeNull();

    await user.selectOptions(
      await screen.findByTestId("picker-notice-campaign"),
      "camp-2",
    );

    // The tab now loads the CHOSEN campaign's inspiration, in place.
    await waitFor(() =>
      expect(
        urls().some((u) => u.includes("/api/campaigns/camp-2/inspiration")),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId("picker-notice-campaign"),
      ).not.toBeInTheDocument(),
    );
  });

  it("carries the picker's choice through to the platforms step", async () => {
    const user = await openPickerOnPlanPath(THREE_CAMPAIGNS);

    await user.click(await screen.findByRole("tab", { name: "Niche" }));
    await user.selectOptions(
      await screen.findByTestId("picker-notice-campaign"),
      "camp-3",
    );

    // Close the slideout and walk to step ④ — the choice is already made.
    await user.click(screen.getByRole("button", { name: /close/i }));
    for (let i = 0; i < 3; i += 1) {
      await user.click(await screen.findByRole("button", { name: "Continue" }));
    }

    const select = (await screen.findByLabelText(
      "Campaign",
    )) as HTMLSelectElement;
    expect(select.value).toBe("camp-3");
  });

  it("shows no campaign-scoped tabs at all when there are no campaigns", async () => {
    await openPickerOnPlanPath([]);

    expect(await screen.findByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "This campaign" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Niche" })).not.toBeInTheDocument();
  });
});
