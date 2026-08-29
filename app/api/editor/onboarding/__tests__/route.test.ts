/**
 * The one /api/editor route that is EXEMPT from the onboarding gate. If the
 * exemption is ever dropped, an approved editor is 403'd out of the only screen
 * that can clear the 403 — a deadlock with no way out but a DB edit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  requireEditor: vi.fn(),
  profileFindUnique: vi.fn(),
  setEditorOnboardingDismissed: vi.fn(),
  completeEditorOnboarding: vi.fn(),
  getEditorOnboardingRoadmap: vi.fn(),
}));

vi.mock("@/lib/editor/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/auth")>();
  return { ...actual, requireEditor: h.requireEditor };
});
vi.mock("@/lib/prisma", () => ({
  prisma: { editorProfile: { findUnique: h.profileFindUnique } },
}));
vi.mock("@/lib/editor/provisioning", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/editor/provisioning")
  >();
  return {
    ...actual,
    completeEditorOnboarding: h.completeEditorOnboarding,
    setEditorOnboardingDismissed: h.setEditorOnboardingDismissed,
  };
});
// The roadmap loader hits Prisma AND Discord; the route's contract is that it
// SERVES it, not how it is built (that is lib/editor/__tests__/*).
vi.mock("@/lib/editor/onboarding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/onboarding")>();
  return { ...actual, getEditorOnboardingRoadmap: h.getEditorOnboardingRoadmap };
});

import { GET, POST, PATCH } from "@/app/api/editor/onboarding/route";
import { buildEditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";

/** One frozen roadmap. `complete` is flipped per test by the signals, never by hand. */
function roadmap(opts: { done: boolean }) {
  return buildEditorOnboardingRoadmap({
    discord: {
      allowed: opts.done,
      reason: opts.done ? "member" : "not_linked",
      message: "…",
      joinUrl: "https://discord.gg/test",
      actionLabel: "Connect Discord",
      userActionable: !opts.done,
    },
    discordRequirement: opts.done ? "met" : "unmet",
    hasDestination: opts.done,
    paypalEmailMasked: opts.done ? "ed****@example.com" : null,
    usPerson: opts.done ? true : null,
    hasTaxForm: opts.done,
    taxSatisfied: opts.done,
  });
}

/**
 * These handlers go through `routeHandler` (lib/api/json-boundary.ts), whose
 * route-facing type requires the `req` Next always passes — so a zero-argument
 * call is a type error, not a shortcut. None of the verbs exercised here reads
 * the request, so one shared throwaway is the whole fixture.
 */
const anyReq = () => new Request("https://test.local/");
const patchReq = (body: unknown) =>
  new Request("https://test.local/", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });


beforeEach(() => {
  vi.clearAllMocks();
  h.requireEditor.mockResolvedValue({ userId: "editor-1", error: null });
  h.profileFindUnique.mockResolvedValue(null);
  h.completeEditorOnboarding.mockResolvedValue(null);
  h.setEditorOnboardingDismissed.mockResolvedValue(true);
  h.getEditorOnboardingRoadmap.mockResolvedValue(roadmap({ done: false }));
});

describe("the gate exemption", () => {
  it("ALL THREE verbs ask requireEditor to skip the onboarding gate", async () => {
    await GET(anyReq());
    await POST(anyReq());
    await PATCH(patchReq({ dismissed: true }));
    for (const call of h.requireEditor.mock.calls) {
      expect(call[0]).toMatchObject({ allowIncompleteOnboarding: true });
    }
  });

  it("still refuses a non-editor", async () => {
    const { NextResponse } = await import("next/server");
    h.requireEditor.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    expect((await GET(anyReq())).status).toBe(403);
    expect((await POST(anyReq())).status).toBe(403);
    expect(h.completeEditorOnboarding).not.toHaveBeenCalled();
  });
});

/**
 * ⚠️ RE-EXPRESSED, NOT WEAKENED (owner 2026-08-27: *"there should be an
 * onboaridng page for editors too"* / *"when they sign up to ripple just make
 * them join the discrod"*).
 *
 * GET used to answer with the four-step BRIEF, whose `complete` meant "the
 * editor pressed a button". It now answers with the Discord / PayPal / tax
 * ROADMAP — the same fact `claimEditRequest` already refused on — so `complete`
 * changed meaning. The brief's acknowledgement did NOT disappear: it is now
 * `acknowledged`, and the two assertions below that used to live on `complete`
 * live on it instead. Both facts are still pinned; neither is dropped.
 */
describe("GET", () => {
  it("reports ACKNOWLEDGED for an editor with no profile (seated the old way)", async () => {
    const body = await (await GET(anyReq())).json();
    expect(body.acknowledged).toBe(true);
    expect(body.status).toBeNull();
    expect(body.steps.length).toBeGreaterThan(0);
  });

  it("reports NOT ACKNOWLEDGED for an approved applicant who has not finished", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: null,
    });

    expect((await (await GET(anyReq())).json()).acknowledged).toBe(false);
  });

  /**
   * ⛔ THE LOCK BUG THIS ROUTE CAUSED. `useEditorOnboardingRoadmap`'s guard
   * requires `pct` + `trail` + `discord`; the brief payload has none of them, so
   * serving the brief made the hook report "ready" with `discord: undefined`
   * and `app/editor/layout.tsx` locked on the wrong fact, silently.
   */
  it("serves the ROADMAP shape the client guard requires", async () => {
    const body = await (await GET(anyReq())).json();
    expect(typeof body.pct).toBe("number");
    expect(Array.isArray(body.trail)).toBe(true);
    expect(body.discord).toMatchObject({ allowed: false, reason: "not_linked" });
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual([
      "discord",
      "paypal",
      "tax",
    ]);
  });

  it("`complete` is the ROADMAP's — the same fact claimEditRequest refuses on", async () => {
    expect((await (await GET(anyReq())).json()).complete).toBe(false);

    h.getEditorOnboardingRoadmap.mockResolvedValue(roadmap({ done: true }));
    expect((await (await GET(anyReq())).json()).complete).toBe(true);
  });

  /**
   * ⚠️ THE INDETERMINATE VALVE, END TO END. A Discord outage is a statement
   * about OUR bot, never about the editor. If it ever blocks, one rate limit on
   * our token locks every editor out of every job and out of pay.
   */
  it("a Discord outage does NOT make the roadmap incomplete", async () => {
    h.getEditorOnboardingRoadmap.mockResolvedValue(
      buildEditorOnboardingRoadmap({
        discord: {
          allowed: false,
          reason: "rate_limited",
          message: "That's on us, not you.",
          joinUrl: "https://discord.gg/test",
          actionLabel: "Try again",
          userActionable: false,
        },
        discordRequirement: "indeterminate",
        hasDestination: true,
        paypalEmailMasked: "ed****@example.com",
        usPerson: true,
        hasTaxForm: true,
        taxSatisfied: true,
      }),
    );
    const body = await (await GET(anyReq())).json();
    expect(body.complete).toBe(true);
    expect(body.steps.find((s: { id: string }) => s.id === "discord").optional).toBe(true);
  });
});

describe("POST", () => {
  it("stamps and answers complete", async () => {
    const stamped = new Date("2026-08-20T10:00:00Z");
    h.completeEditorOnboarding.mockResolvedValue(stamped);

    const body = await (await POST(anyReq())).json();
    expect(h.completeEditorOnboarding).toHaveBeenCalledWith("editor-1");
    expect(body).toMatchObject({ ok: true, complete: true });
  });

  it("answers complete for an editor who had nothing to stamp", async () => {
    expect((await (await POST(anyReq())).json()).complete).toBe(true);
  });
});

/**
 * ═══ PATCH — PUT THE PAGE AWAY, AND BRING IT BACK ═════════════════════════
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*.
 *
 * ⛔ IT IS A DISPLAY PREFERENCE. One nullable timestamp, surfaced by GET as
 * `display.dismissed` AFTER the roadmap is built. It can never reach the claim
 * gate or the payout gate — `lib/editor/__tests__/onboarding-dismissal-gates-nothing.test.ts`
 * proves that structurally; this suite pins the wire contract.
 */
describe("PATCH — the display stamp", () => {
  /**
   * ⚠️ THROUGH THE SINGLE WRITER. `lib/editor/provisioning.ts` is the only
   * module allowed to write `EditorProfile` — a privilege boundary, pinned by
   * editor-profile-single-writer.test.ts. The route must not reach prisma.
   */
  it("dismiss goes through setEditorOnboardingDismissed, never prisma directly", async () => {
    const res = await PATCH(patchReq({ dismissed: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, dismissed: true, stamped: true });
    expect(h.setEditorOnboardingDismissed).toHaveBeenCalledWith("editor-1", true);
  });

  it("REVERSIBLE: bringing it back asks the writer to clear the stamp", async () => {
    expect((await PATCH(patchReq({ dismissed: false }))).status).toBe(200);
    expect(h.setEditorOnboardingDismissed).toHaveBeenCalledWith("editor-1", false);
  });

  it("rejects a non-boolean body without writing anything", async () => {
    expect((await PATCH(patchReq({ dismissed: "yes" }))).status).toBe(400);
    expect((await PATCH(anyReq())).status).toBe(400);
    expect(h.setEditorOnboardingDismissed).not.toHaveBeenCalled();
  });

  it("an editor seated the old way (no profile row) is not a 404 — `stamped: false`", async () => {
    h.setEditorOnboardingDismissed.mockResolvedValue(false);
    const res = await PATCH(patchReq({ dismissed: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stamped: false });
  });

  it("GET surfaces the stamp as `display.dismissed`, and NEVER as `complete`", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: new Date(),
      onboardingDismissedAt: new Date(),
    });
    h.getEditorOnboardingRoadmap.mockResolvedValue(roadmap({ done: false }));

    const body = await (await GET(anyReq())).json();
    expect(body.display).toEqual({ dismissed: true });
    // ⛔ The gate's own fact is untouched by the dismissal.
    expect(body.complete).toBe(false);
  });

  it("an undismissed editor reads `display.dismissed: false`", async () => {
    h.profileFindUnique.mockResolvedValue({
      status: "APPROVED",
      onboardingCompletedAt: new Date(),
      onboardingDismissedAt: null,
    });
    expect((await (await GET(anyReq())).json()).display).toEqual({
      dismissed: false,
    });
  });
});
