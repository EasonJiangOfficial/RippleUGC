// @vitest-environment jsdom
/**
 * The "No campaign picked yet" notice must be an ACTION, not an instruction.
 *
 * The two campaign-scoped tabs are shown on the new-video composer from the
 * moment the picker opens — but the composer's campaign `<select>` lives at the
 * PLATFORMS step, three steps after the reference step the picker opens from
 * (PLAN_STEPS, lib/planner/composer-steps.ts), and it is occluded by the
 * slideout while the picker is up. Copy that says "choose this post's campaign"
 * therefore names a control the user cannot reach, and both new tabs are a
 * permanent apology for anyone with 2+ campaigns.
 *
 * So the notice takes the choice itself when the opener hands it
 * `campaignOptions` + `onCampaignChange`. Verified here:
 *   - the chooser renders inside the notice on BOTH campaign-scoped tabs;
 *   - choosing reports the id back to the opener (which owns `campaignId`);
 *   - with no chooser wired the notice keeps its original instructional copy
 *     and renders no `<select>` — the planner surface must not sprout one;
 *   - an empty `campaignOptions` is treated as "nothing to choose".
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
import { closeOptions, openOptions, pickOption, selectedText } from "../helpers/select-field";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

const CAMPAIGNS = [
  { id: "camp-1", name: "Summer drops" },
  { id: "camp-2", name: "Gym reels" },
  { id: "camp-3", name: "Recipe shorts" },
];

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/inspiration/niche-videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ niche: null, items: [], nextCursor: null }),
      } as Response;
    }
    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    }
    if (url.includes("/inspiration")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sources: [] }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

function renderPanel(
  props: Partial<React.ComponentProps<typeof InspirationPickerPanel>> = {},
) {
  return render(
    withToast(
      <InspirationPickerPanel
        postId="post-1"
        open
        onClose={() => {}}
        onPicked={() => {}}
        campaignScoped
        campaignId={null}
        {...props}
      />,
    ),
  );
}

describe("InspirationPickerPanel — the no-campaign notice takes the choice", () => {
  it("offers a campaign chooser on the This campaign tab", async () => {
    const user = userEvent.setup();
    const onCampaignChange = vi.fn();
    renderPanel({ campaignOptions: CAMPAIGNS, onCampaignChange });

    await user.click(await screen.findByRole("tab", { name: "This UGC deal" }));
    expect(await screen.findByText(/no UGC deal picked yet/i)).toBeInTheDocument();

    const select = await screen.findByTestId("picker-notice-campaign");
    expect(select).toBeInTheDocument();
    expect(selectedText(select)).toBe("Select a UGC deal…");
    // Every campaign the opener knows about is offered, by name. The menu is
    // the app's standard dropdown (owner 2026-10-29: "the ui need to match"),
    // so it is opened before its options exist; each row is a DealOptionRow.
    const options = openOptions(select);
    expect(options).toHaveLength(CAMPAIGNS.length);
    for (const c of CAMPAIGNS) {
      expect(screen.getByRole("option", { name: new RegExp(c.name) })).toBeInTheDocument();
    }
    closeOptions();

    await pickOption(select, /Gym reels/);
    expect(onCampaignChange).toHaveBeenCalledTimes(1);
    expect(onCampaignChange).toHaveBeenCalledWith("camp-2");
    // An action picker: the placeholder comes back after the pick.
    expect(selectedText(screen.getByTestId("picker-notice-campaign"))).toBe(
      "Select a UGC deal…",
    );
  });

  it("offers the same chooser on the Niche tab", async () => {
    const user = userEvent.setup();
    const onCampaignChange = vi.fn();
    renderPanel({ campaignOptions: CAMPAIGNS, onCampaignChange });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));
    expect(await screen.findByText(/no UGC deal picked yet/i)).toBeInTheDocument();

    await pickOption(
      await screen.findByTestId("picker-notice-campaign"),
      /Recipe shorts/,
    );
    expect(onCampaignChange).toHaveBeenCalledTimes(1);
    expect(onCampaignChange).toHaveBeenCalledWith("camp-3");
  });

  it("keeps the notice instructional, with no select, when nothing is wired", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole("tab", { name: "This UGC deal" }));
    expect(await screen.findByText(/no UGC deal picked yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Choose this post's UGC deal/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("picker-notice-campaign"),
    ).not.toBeInTheDocument();
  });

  it("treats an empty campaign list as nothing to choose", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignOptions: [], onCampaignChange: vi.fn() });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));
    expect(await screen.findByText(/no UGC deal picked yet/i)).toBeInTheDocument();
    expect(
      screen.queryByTestId("picker-notice-campaign"),
    ).not.toBeInTheDocument();
  });

  it("never asks the server about a campaign that has not been chosen", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignOptions: CAMPAIGNS, onCampaignChange: vi.fn() });

    await user.click(await screen.findByRole("tab", { name: "This UGC deal" }));
    await user.click(screen.getByRole("tab", { name: "Niche" }));
    await waitFor(() =>
      expect(
        screen.queryByTestId("picker-notice-campaign"),
      ).toBeInTheDocument(),
    );

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/api/campaigns/"))).toBe(false);
  });
});
