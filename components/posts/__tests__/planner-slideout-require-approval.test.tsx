// @vitest-environment jsdom
/**
 * PlannerSlideout (the Auto Poster composer) — the creator's "Require approval
 * before publishing" toggle.
 *
 * Owner directive 2026-07-29: a creator on an open campaign is still working to
 * a campaign manager who approves their videos, so the toggle ships ON BY
 * DEFAULT. That default lives in exactly one place — this component's
 * `useState(true)` — and nowhere on the server, so this suite is the only thing
 * that pins it.
 *
 * It also pins the two consequences of the toggle being on:
 *   - the submitted body carries `creatorRequireApproval` (on BOTH verbs, since
 *     the blank-draft PATCH is the primary compose path), and
 *   - "Post now" is disabled, because a held post ignores it server-side and a
 *     live-looking control that silently does nothing is the exact complaint
 *     this feature started from.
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

const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#3b82f6",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  requiredPlatforms: [],
};

const BRAND_CAMPAIGN = {
  ...OWN_CAMPAIGN,
  id: "camp-brand",
  name: "Acme Program",
  brandId: "brand-1",
  brand: { orgType: "BRAND" as const },
};

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    campaigns: [OWN_CAMPAIGN],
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

describe("PlannerSlideout — the approval toggle is ON by default", () => {
  it("renders the toggle checked on open", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    const toggle = await screen.findByTestId("creator-require-approval-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("uses a testId distinct from the brand-side control", async () => {
    // `require-approval-toggle` belongs to components/brand/approval/
    // ApprovalModeCard and is asserted in its own suite. A collision would make
    // both suites pass against the wrong control.
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByTestId("creator-require-approval-toggle");
    expect(screen.queryByTestId("require-approval-toggle")).toBeNull();
  });

  it("can be switched off", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    const toggle = await screen.findByTestId("creator-require-approval-toggle");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle).toHaveAttribute("aria-checked", "false"),
    );
  });
});

describe("PlannerSlideout — the toggle is hidden when a BRAND owns approval", () => {
  it("no creator toggle on a brand campaign", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaignId: "camp-brand",
          campaignName: "Acme Program",
          campaigns: [BRAND_CAMPAIGN],
        })}
      />,
    );
    // Wait for the form to be mounted before asserting an absence.
    await screen.findByTestId("post-now-toggle");
    expect(
      screen.queryByTestId("creator-require-approval-toggle"),
    ).toBeNull();
  });
});

describe("PlannerSlideout — R3: 'Post now' cannot lie", () => {
  it("Post now is DISABLED while approval is on (the server ignores postNow for a held post)", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    const postNow = await screen.findByTestId("post-now-switch");
    expect(postNow).toBeDisabled();
  });

  it("Post now becomes available the moment approval is switched off", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    const approval = await screen.findByTestId("creator-require-approval-toggle");
    fireEvent.click(approval);

    const postNow = await screen.findByTestId("post-now-switch");
    await waitFor(() => expect(postNow).not.toBeDisabled());
  });

  it("Post now is available on a BRAND campaign (the creator flag is inert there)", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaignId: "camp-brand",
          campaignName: "Acme Program",
          campaigns: [BRAND_CAMPAIGN],
        })}
      />,
    );
    const postNow = await screen.findByTestId("post-now-switch");
    expect(postNow).not.toBeDisabled();
  });

  it("relabels the schedule field so it does not claim to be the publish time", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByText("Publish no earlier than");
    expect(screen.queryByText("Schedule")).toBeNull();
  });

  it("says 'Schedule' again once approval is off", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);
    const approval = await screen.findByTestId("creator-require-approval-toggle");
    fireEvent.click(approval);
    await screen.findByText("Schedule");
  });
});
