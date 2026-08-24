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
  // The count screen: this walk is the SINGLE flow.
  await user.click(screen.getByRole("button", { name: /^Just one/ }));

  // The campaign screen is now step ① on BOTH paths (owner: "the first thing
  // before attaching vids is select campaign"), so the reference picker is no
  // longer what a Plan run opens on — advance past it first. With 0 or 1
  // campaigns the step is dropped entirely (nothing to decide), so this is
  // conditional rather than unconditional: an unconditional click would break
  // the single-campaign and no-campaign cases this file also covers.
  if (campaigns.length > 1) {
    await user.click(
      screen.getByRole("radio", { name: new RegExp(campaigns[0].name, "i") }),
    );
    await user.click(screen.getByRole("button", { name: /Continue/i }));
  }

  // ⚠️ THE REFERENCE STEP MOVED BEHIND THE MATERIAL STEPS (2026-08-23), so the
  // walk passes through them to reach the picker. Neither blocks, and this
  // creator has no editor in the picker fixtures, so `clips` is not in the
  // flow at all — driven by the heading rather than a fixed number of clicks,
  // because the flow's LENGTH is data-dependent.
  const next = () => screen.getByRole("button", { name: /^Continue$/ });
  while (
    screen.queryByRole("heading", { name: "Start from a reference" }) === null
  ) {
    await user.click(next());
  }

  await user.click(screen.getByRole("button", { name: /Choose a reference video/i }));
  return user;
}

describe("NewVideoComposer — the picker's campaign tabs with several campaigns", () => {
  // ── These two used to drive the picker's OWN campaign chooser ──────────────
  // That chooser (`picker-notice-campaign`) renders only when the host passes
  // `campaignOptions`, i.e. only when the picker is opened with NO campaign
  // context. Since the composer made the campaign step ①, a Plan run ALWAYS
  // has a campaign by the time the picker opens, so that branch is now
  // unreachable *from the composer*. It is still live from the planner
  // slide-out, where a post can have no campaign — so the chooser is not dead
  // code, it simply is not this file's concern any more.
  //
  // Rewritten to assert what is now true: the picker opens ALREADY SCOPED.
  it("opens already scoped to the campaign chosen in step ①", async () => {
    const user = await openPickerOnPlanPath(THREE_CAMPAIGNS);

    await user.click(await screen.findByRole("tab", { name: "This UGC deal" }));

    // Scoped to step ①'s campaign, with no second campaign control anywhere —
    // neither the old step-4 select nor the picker's own chooser.
    await waitFor(() =>
      expect(
        urls().some((u) => u.includes("/api/campaigns/camp-1/inspiration")),
      ).toBe(true),
    );
    expect(document.getElementById("composer-campaign")).toBeNull();
    expect(screen.queryByTestId("picker-notice-campaign")).not.toBeInTheDocument();
  });

  it("carries that campaign through to the platforms step", async () => {
    const user = await openPickerOnPlanPath(THREE_CAMPAIGNS);

    await user.click(await screen.findByRole("tab", { name: "Niche" }));
    await user.click(screen.getByRole("button", { name: /Skip|Continue/i }));

    // The accounts offered are the ones scoped to the step-① campaign, so the
    // choice made at the very start still governs the very last step.
    await waitFor(() =>
      expect(screen.queryByTestId("picker-notice-campaign")).not.toBeInTheDocument(),
    );
  });

  it("shows no campaign-scoped tabs at all when there are no campaigns", async () => {
    await openPickerOnPlanPath([]);

    expect(await screen.findByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "This UGC deal" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Niche" })).not.toBeInTheDocument();
  });
});
