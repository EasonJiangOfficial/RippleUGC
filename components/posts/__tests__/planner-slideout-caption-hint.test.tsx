// @vitest-environment jsdom
/**
 * Caption-field info tooltip in PlannerSlideout ("Drive fills your plan"
 * addendum): a small info icon next to the Caption label tells Drive
 * auto-uploader users to name their video file to match the caption so it
 * fills the planned post. Shows on hover AND keyboard focus (tabbable span
 * with title/aria-label for assistive tech).
 *
 * Covers BOTH caption fields the slideout renders:
 *   - create mode (the new-post composer's Caption textarea), and
 *   - edit/view mode (an existing post's Caption block).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { CAPTION_DRIVE_MATCH_HINT } from "@/lib/planner/drive-fill";

// ─── Mock surface (mirrors planner-slideout-ig-settings-reset.test.tsx) ──────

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

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    ...toast,
  }),
}));

// next/dynamic components (InspirationPickerPanel) never open in this test —
// stub the loader so no lazy import fires in jsdom.
vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

// InspirationSection fetches creator videos on mount — irrelevant here.
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function makeExistingPost() {
  return {
    id: "post-1",
    description: "A planned caption",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
  };
}

/** jsdom has no EventSource — the slideout opens one for SCHEDULED/PUBLISHING
 *  posts (real-time status updates). An inert stand-in is all the tests need. */
class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => makeExistingPost() };
      }
      return { ok: false, json: async () => ({}) };
    }),
  );
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("PlannerSlideout — caption field Drive-matching hint", () => {
  it("keeps the caption draft open without claiming a pending Swello edit is saved", async () => {
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => init?.method === "PATCH"
      ? new Response(JSON.stringify({ swelloEdit: { status: "RESULTS", results: [{ operationId: "a", status: "UNKNOWN" }] } }), { status: 202 })
      : String(input).includes("/api/posts/post-1") ? { ok: true, json: async () => ({ ...makeExistingPost(), targets: [{ id: "target", status: "SCHEDULED", connectedAccount: { id: "account", platform: "INSTAGRAM", username: "synthetic" } }] }) } as Response : baseFetch(input, init)));
    const updated = vi.fn();
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1", onPostUpdated: updated })} />);
    fireEvent.click(await screen.findByTitle("Click to edit caption"));
    fireEvent.change(screen.getByPlaceholderText("Write your caption..."), { target: { value: "New caption" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(updated).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("Write your caption...")).toHaveValue("New caption");
  });
  it("create mode: the info icon renders next to the Caption label with the hint", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const hint = await screen.findByTestId("caption-drive-hint");
    expect(hint).toHaveAttribute("title", CAPTION_DRIVE_MATCH_HINT);
    expect(hint).toHaveAttribute("aria-label", CAPTION_DRIVE_MATCH_HINT);
    // Keyboard-focusable so the tooltip shows on focus, not just hover.
    expect(hint).toHaveAttribute("tabindex", "0");
    // The tooltip body carries the exact copy.
    expect(hint.textContent).toContain(CAPTION_DRIVE_MATCH_HINT);
    // It sits inside the Caption label.
    expect(hint.closest("label")?.textContent).toContain("Caption");
  });

  it("edit/view mode: an existing post's Caption block carries the same hint", async () => {
    render(
      <PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />,
    );

    // Wait for the loaded post's caption to render. Caption is a
    // single-line <input> (owner request 2026-07-22, presentation-only —
    // same field/value), so it has no text-node content to query by text;
    // its content lives in the DOM `value` property instead.
    await screen.findByDisplayValue("A planned caption");
    const hint = screen.getByTestId("caption-drive-hint");
    expect(hint).toHaveAttribute("title", CAPTION_DRIVE_MATCH_HINT);
    expect(hint.closest("label")?.textContent).toContain("Caption");
  });

  it("the hint copy contains no em or en dashes (user-facing copy rule)", () => {
    expect(CAPTION_DRIVE_MATCH_HINT).not.toMatch(/[–—]/);
  });
});
