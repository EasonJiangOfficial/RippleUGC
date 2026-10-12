// @vitest-environment jsdom
/**
 * PlannerSlideout (the Auto Poster composer) — destination checkboxes force
 * ON a connected account whose platform the active campaign requires (owner
 * request 2026-07-22). Per the brief: this is the ONE enforcement point that
 * is a real (soft) lock rather than pure visibility — the creator cannot
 * uncheck a required-platform destination; every OTHER platform stays freely
 * toggleable exactly as before.
 *
 * `requiredPlatforms` is resolved from the `campaigns` (CampaignOption[])
 * list prop matching `campaignId` — mirrors how `campaignAccounts` /
 * `campaignDefaultHashtags` already resolve via `activeCampaign`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};
const TIKTOK_ACCOUNT = {
  id: "acc-tt-1",
  platform: "TIKTOK",
  username: "tikker",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT, TIKTOK_ACCOUNT],
    campaigns: [
      {
        id: "camp-1",
        name: "Campaign One",
        color: "#3b82f6",
        connectedAccounts: [IG_ACCOUNT, TIKTOK_ACCOUNT],
        requiredPlatforms: ["INSTAGRAM"],
      },
    ],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function setupFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }) as Response),
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal("EventSource", FakeEventSource);
  setupFetch();
});

describe("PlannerSlideout — required-platform destinations forced on", () => {
  it("both accounts start selected (existing default-all-connected behavior)", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    await waitFor(() =>
      expect(screen.getByTestId("account-checkbox-acc-ig-1")).toBeInTheDocument(),
    );
    expect(
      screen.getByTestId("account-checkbox-acc-ig-1").querySelector("input"),
    ).toBeChecked();
    expect(
      screen.getByTestId("account-checkbox-acc-tt-1").querySelector("input"),
    ).toBeChecked();
  });

  it("shows a Required badge on the required-platform account only", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId("account-required-badge-acc-ig-1");
    expect(screen.queryByTestId("account-required-badge-acc-tt-1")).toBeNull();
  });

  it("clicking the required (Instagram) checkbox does NOT uncheck it", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    await waitFor(() =>
      expect(screen.getByTestId("account-checkbox-acc-ig-1")).toBeInTheDocument(),
    );
    const igInput = screen
      .getByTestId("account-checkbox-acc-ig-1")
      .querySelector("input")!;
    expect(igInput).toBeChecked();

    fireEvent.click(igInput);

    expect(igInput).toBeChecked();
  });

  it("clicking a non-required (TikTok) checkbox still toggles it off normally", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    await waitFor(() =>
      expect(screen.getByTestId("account-checkbox-acc-tt-1")).toBeInTheDocument(),
    );
    const ttInput = screen
      .getByTestId("account-checkbox-acc-tt-1")
      .querySelector("input")!;
    expect(ttInput).toBeChecked();

    fireEvent.click(ttInput);

    expect(ttInput).not.toBeChecked();
  });

  it("renders no Required badges when the campaign has no required platforms", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaigns: [
            {
              id: "camp-1",
              name: "Campaign One",
              color: "#3b82f6",
              connectedAccounts: [IG_ACCOUNT, TIKTOK_ACCOUNT],
              requiredPlatforms: [],
            },
          ],
        })}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("account-checkbox-acc-ig-1")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("account-required-badge-acc-ig-1")).toBeNull();
    expect(screen.queryByTestId("account-required-badge-acc-tt-1")).toBeNull();
  });
});
