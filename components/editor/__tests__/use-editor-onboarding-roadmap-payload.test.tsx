// @vitest-environment jsdom
/**
 * THE SHAPE GUARD THAT KEEPS THE WORKSPACE LOCK HONEST.
 *
 * Owner, 2026-08-27: *"there should be an onboaridng page for editors too"* and
 * *"when they sign up to ripple just make them join the discrod"*.
 *
 * ⚠️ WHAT THIS PINS, AND WHY IT IS NOT COSMETIC. Until 2026-08-27
 * `isRoadmapPayload` checked only `{complete: boolean, steps: array}` — a shape
 * the FOUR-STEP READ-AND-CONFIRM BRIEF (`app/editor/onboarding/steps.ts`) also
 * satisfies. `/api/editor/onboarding` was serving that brief, so the hook
 * reported `status: "ready"` with `roadmap.discord === undefined`, and
 * `app/editor/layout.tsx`'s lock silently gated on "did the editor press a
 * button" instead of Discord / PayPal / tax — while `claimEditRequest` went on
 * 403ing NOT_ONBOARDED against the real roadmap with nothing on screen to
 * explain it.
 *
 * The brief payload MUST be rejected here. If this test is ever relaxed, the
 * next shape drift is silent again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EDITOR_ONBOARDING_STEPS } from "@/app/editor/onboarding/steps";
import { buildEditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";
import { useEditorOnboardingRoadmap } from "@/components/editor/useEditorOnboardingRoadmap";

/**
 * `isRoadmapPayload` is module-private on purpose (it is an implementation
 * detail of the hook, not an API). It is exercised the way production does:
 * through the hook's own fetch, asserting the STATUS it lands on.
 */
async function statusFor(body: unknown): Promise<"ready" | "error"> {
  const { renderHook, waitFor } = await import("@testing-library/react");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
  const { result } = renderHook(() => useEditorOnboardingRoadmap());
  await waitFor(() => expect(["ready", "error"]).toContain(result.current.status));
  return result.current.status as "ready" | "error";
}

const ROADMAP = buildEditorOnboardingRoadmap({
  discord: {
    allowed: false,
    reason: "not_linked",
    message: "Connect your Discord account.",
    joinUrl: "https://discord.gg/test",
    actionLabel: "Connect Discord",
    userActionable: true,
  },
  discordRequirement: "unmet",
  hasDestination: false,
  paypalEmailMasked: null,
  usPerson: null,
  hasTaxForm: false,
  taxSatisfied: false,
});

/** Exactly what `/api/editor/onboarding` used to answer with. */
const BRIEF_PAYLOAD = {
  steps: EDITOR_ONBOARDING_STEPS,
  complete: false,
  completedAt: null,
  status: null,
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("useEditorOnboardingRoadmap — payload guard", () => {
  it("REJECTS the four-step brief, which satisfies {complete, steps}", async () => {
    // Proof the old two-field check would have passed it:
    expect(typeof BRIEF_PAYLOAD.complete).toBe("boolean");
    expect(Array.isArray(BRIEF_PAYLOAD.steps)).toBe(true);
    expect(await statusFor(BRIEF_PAYLOAD)).toBe("error");
  });

  it("ACCEPTS the real roadmap", async () => {
    expect(await statusFor({ ...ROADMAP, acknowledged: true })).toBe("ready");
  });

  it("rejects an HTML error page parsed as anything else", async () => {
    expect(await statusFor({ error: "Forbidden" })).toBe("error");
  });

  it("rejects a roadmap missing the discord gate", async () => {
    const { discord: _discord, ...withoutDiscord } = ROADMAP;
    expect(await statusFor(withoutDiscord)).toBe("error");
  });
});
