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

const handleFetch = async (url: RequestInfo | URL, init?: RequestInit) => {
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
};

const fetchMock = vi.fn(handleFetch);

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
  fetchMock.mockImplementation(handleFetch);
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
    fetchMock.mockImplementation(async (url: RequestInfo | URL) => {
      if (String(url).includes("/edit-request")) throw new Error("offline");
      return respond({ ok: true });
    });
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ LITE IS REFUSED HERE, NOT ABSENT (owner, 2026-08-15)", () => {
  /**
   * ⚠️ INVERTED, NOT DELETED. This block used to be titled "LITE HAS NO EDITING
   * SECTION AT ALL (owner, 2026-08-08)" and asserted `container.textContent`
   * was `""` — the section returned `null` for LITE behind
   * `isEditingSurfaceHiddenForPlan`.
   *
   * Owner, 2026-08-15: *"make sure lite auto-editing in any of the flows is
   * greyed out and shows that they need to upgrade and allows them to skip
   * it"*. So LITE now gets the SAME `PLAN_NOT_ELIGIBLE` card FREE and a lapsed
   * trial always got — one refusal, every ineligible tier — and the guard is
   * gone (the predicate answers false for every plan now anyway).
   */

  it("renders the REFUSAL for a LITE creator — with a way to upgrade", async () => {
    readBody = {
      // ⚠️ RE-STUBBED 2026-08-15, NOT JUST plan/planEligible. `requiredCredits`
      // now has to be a real number here because the refusal copy names it —
      // see below.
      gate: { ...GATE, plan: "LITE", planEligible: false, creditMetered: false },
      request: null,
    };
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // NOT blank any more — that blankness was the bug the owner reported.
    await waitFor(() => expect(container.textContent).not.toBe(""));
    const card = screen.getByTestId("post-edit-request-plan-gate");
    // ⚠️ INVERTED 2026-08-15. This used to pin "Editor requests are on Pro and
    // Max" — a tier name with no price. Owner: "make sure lite auto-editing in
    // any of the flows is greyed out and shows that they need to upgrade and
    // allows them to skip it." `PostEditRequestPanel`'s refusal copy now names
    // the actual PRICE and states the plan carries no credits to pay it with —
    // "Having an editor cut this costs 4 credits, and your plan doesn't
    // include credits. Planning and posting this video yourself carries on as
    // normal." — which is a stronger, more honest disclosure than the tier
    // name it replaced, not a weaker one.
    expect(card).toHaveTextContent(
      /Having an editor cut this costs 4 credits, and your plan doesn't include credits\. Planning and posting this video yourself carries on as normal\./i,
    );
    // A reachable upgrade action, on the page and not behind a hover.
    expect(card.querySelector('a[href="/pricing"]')).not.toBeNull();
    expect(card.querySelector("[title]")).toBeNull();
    // 2026-08-15 — NEW: a disabled twin of the real entry point now renders
    // beneath the notice, so the refusal is not the only thing on screen —
    // the creator sees the control it is describing.
    const locked = screen.getByTestId("post-edit-request-open-locked");
    expect((locked as HTMLButtonElement).disabled).toBe(true);
  });

  it("⛳ THE SKIP PATH: nothing here blocks the row — there is no submit to satisfy", async () => {
    // The dead end this rules out. The section is an ADD-ON to a planner row: it
    // owns no Continue and no required field, so a refused creator closes the
    // slideout and carries on. Proven by the absence of any control that could
    // block, rather than by the presence of a button.
    readBody = {
      gate: { ...GATE, plan: "LITE", planEligible: false, creditMetered: false },
      request: null,
    };
    renderSection();
    await screen.findByTestId("post-edit-request-plan-gate");
    expect(screen.queryByTestId("post-edit-request-submit")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-composer")).toBeNull();
  });

  it("⚠️ FREE and a LAPSED TRIAL see the SAME refusal — one card, every tier", async () => {
    // A lapsed trial's stored plan is still MAX and they HAD editing yesterday;
    // deleting the surface would make a feature they were using vanish with no
    // explanation, which is a support ticket. LITE now gets the same treatment.
    readBody = {
      gate: { ...GATE, plan: "FREE", planEligible: false, creditMetered: false },
      request: null,
    };
    const { container } = renderSection();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).not.toBe("");
    // ⚠️ INVERTED 2026-08-15 alongside the LITE case above — see that test's
    // comment for why. `PostEditRequestPanel`'s refusal copy (not
    // ComposerAssetsStep's — this surface renders its own gate block) now
    // names the price rather than the tier.
    expect(container.textContent).toMatch(
      /Having an editor cut this costs 4 credits, and your plan doesn't include credits\./i,
    );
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

  it("⛳ ELIGIBILITY comes from `planEligible`, never from the plan STRING", async () => {
    // ⚠️ INVERTED. This used to assert `""` — the section read `gate.plan` and
    // deleted itself for the literal string "LITE" even when the gate said the
    // creator was eligible. That second, client-side notion of eligibility is
    // exactly what the removed guard was, and it is gone: `planEligible` is
    // `isEditRequestEligiblePlan(effectivePlan(user))` computed server-side
    // (lib/editor/creator-requests.ts), and it is the only authority the client
    // has. A stale bundle can no longer hide a creator's editing UI.
    readBody = { gate: { ...GATE, plan: "LITE" }, request: null };
    renderSection();
    expect(await screen.findByTestId("post-edit-request-open")).toBeTruthy();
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

  it("Send it back PATCHes the existing remake route with the note", async () => {
    readBody = { gate: GATE, request: DELIVERED_REQUEST };
    renderSection();

    fireEvent.click(await screen.findByTestId("post-edit-request-open-remake"));
    fireEvent.change(screen.getByTestId("post-edit-request-remake-note"), {
      target: { value: "Hook is too slow. Cut the first two seconds." },
    });
    fireEvent.click(screen.getByTestId("post-edit-request-submit-remake"));

    await waitFor(() => {
      const patch = calls.find((c) => c.url === "/api/editing/requests/er_1");
      expect(patch?.init?.method).toBe("PATCH");
    });
    const patch = calls.find((c) => c.url === "/api/editing/requests/er_1")!;
    expect(bodyOf(patch).note).toBe("Hook is too slow. Cut the first two seconds.");
  });

  it("a view-as session hides Keep / Send-back rather than offering 403 buttons", async () => {
    fetchMock.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/impersonate/status")) {
        return respond({ impersonating: true });
      }
      return handleFetch(url, init);
    });
    readBody = { gate: GATE, request: DELIVERED_REQUEST };
    renderSection();

    expect(await screen.findByTestId("post-edit-request-remake-readonly")).toBeTruthy();
    expect(screen.queryByTestId("post-edit-request-open-remake")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-add")).toBeNull();
    expect(screen.getByTestId("post-edit-request-add-readonly")).toBeTruthy();
  });
});

/**
 * THE LATE CHOICE'S REFUND REACHES THE BALANCE READOUTS.
 *
 * Owner, 2026-09-06: *"and that credits refresh when theyre spent refunded"*.
 *
 * Past the delivery deadline the creator picks re-pool or refund
 * (`components/editing/LateChoiceCard.tsx` → `POST /api/editing/requests/[id]`
 * → `repoolLateEditRequest` / `refundLateEditRequest`). The refund branch
 * TOASTS the number — *"N credits went back to your balance"* — and this
 * section's only success callback was `load`, which re-reads the REQUEST and
 * nothing else. So the toast named a figure that no readout on screen moved to,
 * until a hard reload: the same defect the withdraw path above and the
 * planner's deferred delete were each fixed for, on the last creator-driven
 * refund that still had it.
 *
 * This asserts the EVENT, not a rendered number, because the event is the whole
 * contract between a spender and every readout — `useCreditBalance` subscribes
 * to it, and what the figure then does is pinned in
 * `components/credits/__tests__/credits-live-animation.test.tsx`. Asserting a
 * balance here would need this test to also own a `/api/credits/balance` stub
 * and a sidebar, and would then pass or fail for reasons that have nothing to
 * do with the button being wired.
 */
describe("the late choice announces the refund", () => {
  const LATE_REQUEST = {
    ...DELIVERED_REQUEST,
    state: "CLAIMED" as const,
    hasDelivery: false,
    deliveredAt: null,
    // `isEditRequestLate` needs CLAIMED plus a deadline in the past.
    claimedAt: "2026-08-08T09:00:00.000Z",
    deliveryDeadlineAt: "2000-01-01T00:00:00.000Z",
  };

  it("fires CREDITS_CHANGED_EVENT when the creator takes the refund", async () => {
    readBody = { gate: GATE, request: LATE_REQUEST };
    const heard = vi.fn();
    window.addEventListener("ripple:credits-changed", heard);
    try {
      renderSection();

      fireEvent.click(await screen.findByTestId("late-choice-refund"));

      await waitFor(() => {
        const post = calls.find((c) => c.url === "/api/editing/requests/er_1");
        expect(post?.init?.method).toBe("POST");
      });
      await waitFor(() => expect(heard).toHaveBeenCalled());
    } finally {
      window.removeEventListener("ripple:credits-changed", heard);
    }
  });

  /**
   * ⛔ AND NOT BEFORE THE SERVER AGREES. `LateChoiceCard` returns early on a
   * non-ok response, so `onDone` never runs — a refusal must not make every
   * rail in the app re-fetch a balance that did not move.
   */
  it("stays silent when the server refuses the choice", async () => {
    readBody = { gate: GATE, request: LATE_REQUEST };
    const heard = vi.fn();
    window.addEventListener("ripple:credits-changed", heard);
    fetchMock.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/editing/requests/er_1") {
        calls.push({ url: String(url), init });
        return respond({ error: "Too late for that." }, false);
      }
      return handleFetch(url, init);
    });
    try {
      renderSection();
      fireEvent.click(await screen.findByTestId("late-choice-refund"));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(heard).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("ripple:credits-changed", heard);
    }
  });
});

describe("late submission refusal recovery", () => {
  it.each(["INSUFFICIENT_CREDITS", "PLAN_NOT_ELIGIBLE", "TRIAL_EDIT_LIMIT"])("preserves notes and replaces discarded rows with the fresh %s recovery action", async (reason) => {
    fetchMock.mockImplementation(async (url, init) => String(url) === "/api/editing/requests"
      ? respond({ error: "Late refusal", reason }, false) : handleFetch(url, init));
    renderSection();
    fireEvent.click(await screen.findByTestId("post-edit-request-open"));
    await stageOneFile();
    fireEvent.change(screen.getByLabelText(/Notes for the editor/i), { target: { value: "  Keep my notes  " } });
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));
    await screen.findByTestId("editor-submit-refusal");
    expect(screen.getByLabelText(/Notes for the editor/i)).toHaveValue("  Keep my notes  ");
    expect(screen.queryByText("clip.mp4")).toBeNull();
    expect(screen.getByText(/add your files again/)).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
    if (reason === "INSUFFICIENT_CREDITS") expect(screen.getByRole("button", { name: "Buy credits" })).toBeTruthy();
    else {
      expect(screen.getByRole("link", { name: "Choose a plan" }).getAttribute("href")).toBe("/pricing");
      expect(screen.queryByRole("button", { name: "Buy credits" })).toBeNull();
    }
  });
  it("keeps files and client key for an unconfirmed response and prevents double click", async () => {
    const bodies: any[] = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === "/api/editing/requests") {
        bodies.push(JSON.parse(String(init?.body)));
        throw new Error("Response lost");
      }
      return handleFetch(url, init);
    });
    renderSection();
    fireEvent.click(await screen.findByTestId("post-edit-request-open"));
    await stageOneFile();
    const send = screen.getByTestId("post-edit-request-submit");
    fireEvent.click(send); fireEvent.click(send);
    await screen.findByTestId("editor-submit-refusal");
    expect(bodies).toHaveLength(1);
    expect(screen.getByText("clip.mp4")).toBeTruthy();
    fireEvent.click(send);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].clientKey).toBe(bodies[0].clientKey);
  });
});
it("reconciles a changed wallet and gate after a late credit refusal without pretending it spent credits", async () => {
  const heard = vi.fn();
  window.addEventListener("ripple:credits-changed", heard);
  try {
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === "/api/editing/requests") {
        readBody = { gate: { ...GATE, balanceCredits: 0 }, request: null };
        return respond({ error: "Balance changed", reason: "INSUFFICIENT_CREDITS", balanceCredits: 0 }, false);
      }
      return handleFetch(url, init);
    });
    renderSection();
    fireEvent.click(await screen.findByTestId("post-edit-request-open"));
    await stageOneFile();
    fireEvent.click(screen.getByTestId("post-edit-request-submit"));
    await screen.findByTestId("editor-submit-refusal");
    await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/edit-request"))).toHaveLength(2));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("46 credits left")).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  } finally { window.removeEventListener("ripple:credits-changed", heard); }
});
it("keeps a newly uploaded file when only the frozen attempt's original file was discarded", async () => {
  let attempts = 0; let uploads = 0;
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url).includes("/upload-url")) {
      uploads += 1;
      return respond({ uploadUrl: "https://s3.example/signed", storagePath: `edit-requests/u1/${uploads}/clip.mp4`, filename: uploads === 1 ? "clip.mp4" : "later.mp4", kind: "VIDEO", contentType: "video/mp4" });
    }
    if (String(url) === "/api/editing/requests") {
      attempts += 1;
      if (attempts === 1) throw new Error("Lost response");
      return respond({ error: "Insufficient credits", reason: "INSUFFICIENT_CREDITS" }, false);
    }
    return handleFetch(url, init);
  });
  renderSection();
  fireEvent.click(await screen.findByTestId("post-edit-request-open"));
  await stageOneFile();
  fireEvent.click(screen.getByTestId("post-edit-request-submit"));
  await screen.findByTestId("editor-submit-refusal");
  fireEvent.change(screen.getByLabelText(/Add images, clips or sound effects/i), { target: { files: [new File(["later"], "later.mp4", { type: "video/mp4" })] } });
  await screen.findByText("later.mp4");
  fireEvent.click(screen.getByTestId("post-edit-request-submit"));
  await screen.findByText(/add your files again/);
  expect(screen.getByText("later.mp4")).toBeTruthy();
  expect(screen.queryByText("clip.mp4")).toBeNull();
});
it.each(["INVALID_ASSET_PATH", "UPLOAD_NOT_FOUND"])("replaces an invalid frozen %s attempt without deleting later uploads or notes", async (reason) => {
  let attempt = 0; let uploads = 0; const submitted: any[] = [];
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url).includes("/upload-url")) {
      uploads += 1;
      return respond({ uploadUrl: "https://s3.example/signed", storagePath: `edit-requests/u1/${uploads}/clip.mp4`, filename: uploads === 1 ? "clip.mp4" : "later.mp4", kind: "VIDEO", contentType: "video/mp4" });
    }
    if (String(url) === "/api/editing/requests") {
      attempt += 1; submitted.push(JSON.parse(String(init?.body)));
      if (attempt === 1) throw new Error("Lost reply");
      if (attempt === 2) return respond({ error: "Re-add the file", reason }, false);
      return respond({ ok: true });
    }
    return handleFetch(url, init);
  });
  renderSection();
  fireEvent.click(await screen.findByTestId("post-edit-request-open"));
  await stageOneFile();
  fireEvent.change(screen.getByLabelText(/Notes for the editor/i), { target: { value: "Keep these notes" } });
  fireEvent.click(screen.getByTestId("post-edit-request-submit"));
  await screen.findByTestId("editor-submit-refusal");
  fireEvent.change(screen.getByLabelText(/Add images, clips or sound effects/i), { target: { files: [new File(["later"], "later.mp4", { type: "video/mp4" })] } });
  await screen.findByText("later.mp4");
  fireEvent.click(screen.getByTestId("post-edit-request-submit"));
  await screen.findByText(/Some files could not be verified/);
  expect(screen.queryByText("clip.mp4")).toBeNull();
  expect(screen.getByText("later.mp4")).toBeTruthy();
  expect(screen.getByLabelText(/Notes for the editor/i)).toHaveValue("Keep these notes");
  expect(screen.queryByText(/was discarded/)).toBeNull();
  fireEvent.click(screen.getByTestId("post-edit-request-submit"));
  await waitFor(() => expect(submitted).toHaveLength(3));
  expect(submitted[2].clientKey).not.toBe(submitted[0].clientKey);
  expect(submitted[2].storagePaths).toEqual(["edit-requests/u1/2/clip.mp4"]);
});
