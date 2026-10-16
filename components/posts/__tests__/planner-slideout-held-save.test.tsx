// @vitest-environment jsdom
/**
 * PlannerSlideout compose form: the toast after Schedule (B8).
 *
 * A Boosted save answers with `held` / `swello` / `scheduleWarning`. Before this
 * no client read them, so a held, blocked or refused save toasted "Locked in.
 * Your post is ready to go live."
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { createFakeXHR } from "./helpers/fake-xhr";
import { PREMIUM_RAIL_CREDIT_COST, type PremiumRailGate } from "@/lib/plan/premium-rail";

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

const IG_ACCOUNT = { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "POST_FOR_ME" };
const PARTNER_ACCOUNT = { id: "acc-partner-1", platform: "INSTAGRAM", username: "iggy.partner", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER" };
const CAMPAIGN = { id: "camp-1", name: "Personal Brand", color: "#3b82f6", connectedAccounts: [IG_ACCOUNT, PARTNER_ACCOUNT], brandId: null, requiredPlatforms: [], fulfilment: "BOOSTED" as const };

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true, onClose: vi.fn(), campaignId: "camp-1", campaignName: "Personal Brand", campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT, PARTNER_ACCOUNT], campaigns: [CAMPAIGN], prefillDate: "2030-06-09", onPostCreated: vi.fn(), ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const gate: PremiumRailGate = { plan: "MAX", planEligible: true, railAvailable: true, creditMetered: true, balanceCredits: 50, requiredCredits: PREMIUM_RAIL_CREDIT_COST, accountStatus: "ACTIVE" };

/** A planner-created draft: a real row with a video and no targets, so Schedule PATCHes it. */
const blankDraft = {
  id: "post-1", description: "Morning routine w/ the new serum", script: null, hashtags: null, status: "SCHEDULED", rejectionReason: null,
  scheduledAt: "2030-06-10T12:00:00.000Z", createdAt: "2030-06-09T12:00:00.000Z",
  video: { id: "vid-1", filename: "serum.mp4", sizeBytes: "1048576", mimeType: "video/mp4" }, videoUrl: null,
  campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6", brandId: null },
  creatorRequireApproval: false, targets: [], totalViews: 0, revenue: null, logs: [],
};

let finalize: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  finalize = { status: 200, body: {} };
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("XMLHttpRequest", createFakeXHR() as unknown as typeof XMLHttpRequest);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/posts/premium-rail")) return new Response(JSON.stringify(gate));
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = null; } }
    if (method === "PATCH" && body && "postToAccountIds" in body) return new Response(JSON.stringify(finalize.body), { status: finalize.status });
    if (url.includes("/api/posts/post-1")) return new Response(JSON.stringify(blankDraft));
    return new Response("{}");
  }));
});

async function schedule() {
  const onPostCreated = vi.fn();
  render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1", onPostCreated })} />);
  fireEvent.click(await screen.findByRole("button", { name: /schedule post/i }));
  await waitFor(() => expect(onPostCreated).toHaveBeenCalled());
}

describe("the toast after Schedule on a Boosted deal", () => {
  it("an ordinary save still gets a success toast", async () => {
    await schedule();
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(toastMock.warning).not.toHaveBeenCalled();
  });

  it("a HELD save says it is on hold; no 'Locked in'", async () => {
    finalize = { status: 200, body: { ...blankDraft, status: "PENDING_APPROVAL", held: true, swello: "RECEIPT_PENDING" } };
    await schedule();
    expect(toastMock.info).toHaveBeenCalledTimes(1);
    expect(toastMock.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(toastMock.info.mock.calls[0][0]).toMatch(/until you approve it/i);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a BLOCKED save shows the server's sentence as a warning", async () => {
    finalize = { status: 200, body: { ...blankDraft, held: false, swello: "BLOCKED", scheduleWarning: "Your change was saved, but it is not confirmed with the posting partner yet. You do not have enough credits to schedule this Boosted post. Add credits, then try again." } };
    await schedule();
    expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("not confirmed with the posting partner yet"));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a REFUSED save shows the refusal, never success", async () => {
    finalize = { status: 200, body: { ...blankDraft, held: false, swello: "REFUSED", scheduleWarning: "The posting partner did not accept that video. Pick another." } };
    await schedule();
    expect(toastMock.warning).toHaveBeenCalledWith("The posting partner did not accept that video. Pick another.");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a save the partner took but has not confirmed is info, not success", async () => {
    finalize = { status: 200, body: { ...blankDraft, held: false, swello: "RECEIPT_PENDING" } };
    await schedule();
    expect(toastMock.info).toHaveBeenCalledTimes(1);
    expect(toastMock.info.mock.calls[0][0]).toMatch(/sent to the posting partner/i);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
