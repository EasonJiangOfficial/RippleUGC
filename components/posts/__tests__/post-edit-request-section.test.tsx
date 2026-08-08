// @vitest-environment jsdom
/**
 * THE SLIDEOUT'S EDITING SECTION — the wiring, not the pixels.
 *
 * Owner, 2026-08-08: *"editing shouldnt be it's own page. this should be built
 * into the plan post flow and also the auto poster slideout when I click on a
 * row."*
 *
 * ═══ WHAT IS WORTH PINNING HERE ════════════════════════════════════════════
 * Exactly the things a screenshot cannot show and a refactor can silently
 * break:
 *   1. THE ROW LINK. The create POST carries `scheduledPostId`, which is what
 *      makes `addDeliveredEditToPlanner` attach the finished cut to THIS post
 *      instead of minting a second planner row for the same video.
 *   2. NO SECOND CREATE PATH. It posts to `/api/editing/requests` — the same
 *      endpoint the composer's Plan path uses, so the plan gate, the readiness
 *      predicate, the HeadObject re-verification and the atomic 4-credit charge
 *      are the same ones, once.
 *   3. NOTHING RENDERS BEFORE THE GATE LANDS, so an ineligible creator never
 *      sees an editing affordance flash.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import { PostEditRequestSection } from "@/components/posts/PostEditRequestSection";

const GATE = {
  plan: "MAX",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 46,
  requiredCredits: 4,
  accountStatus: "ACTIVE" as const,
};

const DELIVERED_REQUEST = {
  id: "er_1",
  state: "DELIVERED" as const,
  title: "Gym bag essentials",
  caption: null,
  notes: null,
  campaignId: "c1",
  referenceVideoId: "https://www.tiktok.com/@ref/video/1",
  assets: [],
  creditsCharged: 4,
  refundedAt: null,
  claimDeadlineAt: "2026-08-09T09:00:00.000Z",
  deliveryDeadlineAt: null,
  claimedAt: null,
  deliveredAt: "2026-08-09T09:00:00.000Z",
  deliveryNote: null,
  hasDelivery: true,
  addedScheduledPostId: null,
  reclaimCount: 0,
  createdAt: "2026-08-08T09:00:00.000Z",
};

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let readBody: { gate?: unknown; request?: unknown } = { gate: GATE, request: null };

/** `safeJson` reads `.text()`, never `.json()` — the stub must match. */
const respond = (body: unknown, ok = true) =>
  ({
    ok,
    status: ok ? 200 : 400,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
  const href = String(url);
  calls.push({ url: href, init });
  if (href.includes("/edit-request")) return respond(readBody);
  return respond({ ok: true });
});

function renderSection(over: Partial<React.ComponentProps<typeof PostEditRequestSection>> = {}) {
  return render(
    <PostEditRequestSection
      postId="post_1"
      campaignId="c1"
      referenceVideoId="https://www.tiktok.com/@ref/video/1"
      referenceVideoType="TREND_VIDEO"
      referenceVideoSnapshot={{ title: "ref" }}
      caption="Gym bag essentials"
      postHasVideo={false}
      {...over}
    />,
  );
}

const bodyOf = (call: Call) => JSON.parse(String(call.init?.body ?? "{}"));

beforeEach(() => {
  calls = [];
  readBody = { gate: GATE, request: null };
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("the read", () => {
  it("asks ONE row-scoped question, not the whole creator board", async () => {
    renderSection();
    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/posts/post_1/edit-request")).toBe(true),
    );
    // The creator board's 100-row payload is the wrong question for one row.
    expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(false);
  });

  it("renders nothing until the gate lands", () => {
    const { container } = renderSection();
    expect(container.textContent).toBe("");
  });

  it("a failed read leaves the section silent rather than broken", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("creating the request for this row", () => {
  it("posts to the SHARED endpoint, carrying the planner row and the row's reference", async () => {
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(true),
    );
    const create = calls.find((c) => c.url === "/api/editing/requests")!;
    expect(create.init?.method).toBe("POST");
    const body = bodyOf(create);
    // THE LINK. Without it the delivered cut mints a SECOND planner row.
    expect(body.scheduledPostId).toBe("post_1");
    expect(body.referenceVideoId).toBe("https://www.tiktok.com/@ref/video/1");
    expect(body.referenceVideoType).toBe("TREND_VIDEO");
    expect(body.campaignId).toBe("c1");
    // OFF unless the creator ticked the box — the owner said "optional…  have a
    // toggle for people to enable it", and enable is not disable.
    expect(body.autoEdit).toBe(false);
  });

  it("re-reads the row afterwards, so the state replaces the uploader", async () => {
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));

    readBody = { gate: GATE, request: { ...DELIVERED_REQUEST, state: "AVAILABLE", hasDelivery: false } };
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));

    await screen.findByTestId("post-edit-request-state");
    expect(toast.success).toHaveBeenCalled();
  });
});

describe("the delivered cut, and the withdrawal", () => {
  it("Add posts to the existing add-to-planner route with THIS row's campaign", async () => {
    readBody = { gate: GATE, request: DELIVERED_REQUEST };
    const onPostUpdated = vi.fn();
    renderSection({ onPostUpdated });

    fireEvent.click(await screen.findByTestId("post-edit-request-add"));

    await waitFor(() =>
      expect(
        calls.some((c) => c.url === "/api/editing/requests/er_1/add-to-planner"),
      ).toBe(true),
    );
    const add = calls.find((c) => c.url.endsWith("/add-to-planner"))!;
    // The creator chooses nothing: the row already has a campaign, unlike the
    // retired board where the planner row did not exist yet.
    expect(bodyOf(add).campaignId).toBe("c1");
    await waitFor(() => expect(onPostUpdated).toHaveBeenCalled());
  });

  it("Withdraw deletes through the existing route", async () => {
    readBody = {
      gate: GATE,
      request: { ...DELIVERED_REQUEST, state: "AVAILABLE", hasDelivery: false },
    };
    renderSection();

    fireEvent.click(await screen.findByTestId("post-edit-request-withdraw"));

    await waitFor(() => {
      const del = calls.find((c) => c.url === "/api/editing/requests/er_1");
      expect(del?.init?.method).toBe("DELETE");
    });
  });
});
