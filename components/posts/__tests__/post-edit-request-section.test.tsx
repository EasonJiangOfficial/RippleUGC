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
  // The presign half of the ingredient handshake. Needed since 2026-08-08:
  // material is no longer optional on a request, so a submit test that never
  // staged a file would be asserting against a DISABLED button.
  if (href.includes("/api/editing/requests/upload-url")) {
    return respond({
      uploadUrl: "https://s3.example/signed",
      storagePath: "edit-requests/u1/abc/clip.mp4",
      filename: "clip.mp4",
      kind: "VIDEO",
      contentType: "video/mp4",
    });
  }
  return respond({ ok: true });
});

/**
 * Put one file in the tray THROUGH THE REAL COMPONENT PATH — the file input the
 * panel renders, the shared staging client, the presign stub above. A fixture
 * that shoved state in directly would not prove the uploader is reachable, and
 * "the uploader is reachable" is now a conditional fact (owner, 2026-08-08:
 * *"if the toggle is off then dont allow user to upload material"*).
 */
async function stageOneFile() {
  const input = screen.getByLabelText(
    /Add images, clips or sound effects/i,
  ) as HTMLInputElement;
  const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByText("clip.mp4");
}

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

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ LITE HAS NO EDITING SECTION AT ALL (owner, 2026-08-08)", () => {
  /**
   * *"youre going to have to change the plan flow in auto posting to not include
   * the auto editing part for lite plan user"* — said of the composer, and the
   * owner asked for the same on this surface. The composer drops its `assets`
   * step; this drops the whole section. Same rule, one predicate
   * (`isEditingSurfaceHiddenForPlan`, lib/editor/editing-surface.ts), so the two
   * cannot diverge.
   */

  it("renders NOTHING for a LITE creator — omitted, not refused", async () => {
    readBody = {
      gate: { ...GATE, plan: "LITE", planEligible: false, creditMetered: false },
      request: null,
    };
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("⚠️ FREE and a LAPSED TRIAL still SEE the refusal — this is the distinction", async () => {
    // The whole reason the omission predicate is LITE-only. A lapsed trial's
    // stored plan is still MAX and they HAD editing yesterday; deleting the
    // surface would make a feature they were using vanish with no explanation,
    // which is a support ticket. The refusal is what tells them what happened.
    readBody = {
      gate: { ...GATE, plan: "FREE", planEligible: false, creditMetered: false },
      request: null,
    };
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).not.toBe("");
    // The panel's PLAN_NOT_ELIGIBLE copy, verbatim from
    // components/posts/composer/ComposerAssetsStep.tsx.
    expect(container.textContent).toMatch(/Editor requests are on Pro and Max/i);
  });

  it("PRO and MAX keep the full section", async () => {
    for (const plan of ["PRO", "MAX"] as const) {
      calls = [];
      readBody = { gate: { ...GATE, plan }, request: null };
      const { container, unmount } = renderSection();
      await waitFor(() => expect(container.textContent).not.toBe(""));
      expect(screen.getByTestId("post-edit-request-open")).toBeTruthy();
      unmount();
    }
  });

  it("keys off the SERVER-RESOLVED effective plan on the gate, not a client guess", async () => {
    // `gate.plan` is `effectivePlan(user)` computed server-side
    // (lib/editor/creator-requests.ts). Keying off anything the client derives
    // would let a stale bundle hide a paying creator's editing UI — or show it
    // to a tier that has none.
    readBody = { gate: { ...GATE, plan: "LITE" }, request: null };
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // Note `planEligible` is left TRUE here on purpose: even a gate that
    // disagrees with itself must not resurrect LITE's editing UI.
    expect(container.textContent).toBe("");
  });
});

describe("creating the request for this row", () => {
  it("posts to the SHARED endpoint, carrying the planner row and the row's reference", async () => {
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    await stageOneFile();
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
    expect(body.storagePaths).toEqual(["edit-requests/u1/abc/clip.mp4"]);
    // ⚠️ INVERTED 2026-08-08. This assertion used to read `toBe(false)` —
    // "OFF unless the creator ticked the box". It is TRUE here now, and the
    // reason is not a default flip: in THIS surface the creator got in by
    // pressing a button that says "Send this to an editor", so the opt-in
    // already happened. ("Auto-editing" is the owner's name for the HUMAN
    // editing service — "the editor is doing it for them".) The composer's
    // Plan path still starts it false, because there the creator merely walks
    // onto the step; `__tests__/lib/planner/composer-steps.test.ts` pins that.
    expect(body.autoEdit).toBe(true);
  });

  it("carries the creator's directions to the editor", async () => {
    // Owner, 2026-08-08: *"also allow a place for notes/directions along with
    // material upload"*. `EditRequest.notes` already existed and already
    // reached the editor's board — nothing ever WROTE it.
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    await stageOneFile();
    fireEvent.change(screen.getByLabelText(/Notes for the editor/i), {
      target: { value: "  Punchy first three seconds, no music.  " },
    });
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(true),
    );
    const body = bodyOf(calls.find((c) => c.url === "/api/editing/requests")!);
    // Trimmed — a box holding only spaces must not become a blank note block on
    // the editor's row.
    expect(body.notes).toBe("Punchy first three seconds, no music.");
  });

  it("sends NULL notes when the creator wrote none", async () => {
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    await stageOneFile();
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(true),
    );
    expect(bodyOf(calls.find((c) => c.url === "/api/editing/requests")!).notes).toBeNull();
  });

  it("will NOT send an empty tray — material is required, not optional", async () => {
    // Owner, 2026-08-08: *"for autoediting material is required not optional"*.
    // The server refuses it too (AUTO_EDIT_WITHOUT_MATERIAL); this is the half
    // that stops a creator spending a round trip to be told so.
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));

    const submit = screen.getByTestId("post-edit-request-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(false);
  });

  it("re-reads the row afterwards, so the state replaces the uploader", async () => {
    renderSection();
    await screen.findByTestId("post-edit-request-open");
    fireEvent.click(screen.getByTestId("post-edit-request-open"));
    await stageOneFile();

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
