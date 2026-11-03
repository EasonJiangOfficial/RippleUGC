// @vitest-environment jsdom
/**
 * PlannerSlideout never offers, preselects or submits a tracking-only account
 * (provider PUBLIC_HANDLE — added by username). Harness lifted from
 * planner-slideout-held-save.test.tsx.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlannerSlideout, editableTargetAccounts } from "@/components/posts/PlannerSlideout";
import { createFakeXHR } from "./helpers/fake-xhr";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { textOutsideTrackingNotice } from "./helpers/tracking-only-notice";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "user-1", email: "u@example.com" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("next/dynamic", () => ({ default: () => { const DynamicStub = () => null; return DynamicStub; } }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
vi.mock("@/components/posts/PostEditRequestSection", () => ({ PostEditRequestSection: () => null }));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const LOGIN = { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "POST_FOR_ME" };
const TRACKING = { id: "acc-handle", platform: "INSTAGRAM", username: "trackcam", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: PUBLIC_HANDLE_PROVIDER };
const CAMPAIGN = { id: "camp-1", name: "Personal Brand", color: "#3b82f6", connectedAccounts: [LOGIN, TRACKING], brandId: null, requiredPlatforms: [], fulfilment: "NORMAL" as const };

const blankDraft = {
  id: "post-1", description: "Morning routine", script: null, hashtags: null, status: "SCHEDULED", rejectionReason: null,
  scheduledAt: "2030-06-10T12:00:00.000Z", createdAt: "2030-06-09T12:00:00.000Z",
  video: { id: "vid-1", filename: "serum.mp4", sizeBytes: "1048576", mimeType: "video/mp4" }, videoUrl: null,
  campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6", brandId: null },
  creatorRequireApproval: false, targets: [], totalViews: 0, revenue: null, logs: [],
};

let patchBodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  patchBodies = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("XMLHttpRequest", createFakeXHR() as unknown as typeof XMLHttpRequest);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = null; } }
    if (method === "PATCH" && body && "postToAccountIds" in body) {
      patchBodies.push(body);
      return new Response(JSON.stringify(blankDraft));
    }
    if (url.includes("/api/posts/post-1")) return new Response(JSON.stringify(blankDraft));
    return new Response("{}");
  }));
});

describe("PlannerSlideout and a tracking-only account", () => {
  it("never lists it, never preselects it, never submits it", async () => {
    const onPostCreated = vi.fn();
    render(
      <PlannerSlideout
        {...({
          open: true, onClose: vi.fn(), campaignId: "camp-1", campaignName: "Personal Brand", campaignColor: "#3b82f6",
          campaignAccounts: [LOGIN, TRACKING], campaigns: [CAMPAIGN], prefillDate: "2030-06-09",
          existingPostId: "post-1", onPostCreated,
        } as React.ComponentProps<typeof PlannerSlideout>)}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /schedule post/i }));
    await waitFor(() => expect(onPostCreated).toHaveBeenCalled());

    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0].postToAccountIds).toEqual(["acc-ig-1"]);
    // Named once, in the reconnect notice (owner 2026-11-03), and nowhere else.
    expect(screen.getByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on Instagram is tracking only.");
    expect(textOutsideTrackingNotice()).not.toContain("trackcam");
  });

  it("with nothing else to post to, the notice replaces the empty state", async () => {
    render(
      <PlannerSlideout
        {...({
          open: true, onClose: vi.fn(), campaignId: "camp-1", campaignName: "Personal Brand", campaignColor: "#3b82f6",
          campaignAccounts: [TRACKING], campaigns: [{ ...CAMPAIGN, connectedAccounts: [TRACKING] }], prefillDate: "2030-06-09",
          existingPostId: "post-1", onPostCreated: vi.fn(),
        } as React.ComponentProps<typeof PlannerSlideout>)}
      />,
    );
    expect(await screen.findByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on Instagram is tracking only.");
    expect(screen.queryByTestId("accounts-empty-rail")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Connect accounts/ })).toHaveAttribute("href", "/posts/create?accounts=1");
  });
});

describe("editableTargetAccounts (the Edit accounts list of a saved post)", () => {
  it("never offers a tracking-only account", () => {
    const list = editableTargetAccounts([LOGIN, TRACKING], { targets: [] });
    expect(list.map((a) => a.id)).toEqual(["acc-ig-1"]);
  });

  it("keeps every saved target listed so it can be unticked", () => {
    const list = editableTargetAccounts([LOGIN, TRACKING], {
      targets: [{ connectedAccount: { id: "acc-old", platform: "TIKTOK", username: "gone" } }],
    });
    expect(list.map((a) => a.id)).toEqual(["acc-ig-1", "acc-old"]);
  });
});
