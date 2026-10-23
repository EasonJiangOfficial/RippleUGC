// @vitest-environment jsdom
/**
 * ⛔ WHOSE ANSWERS ARE ON THIS SCREEN?
 *
 * ═══ THE BUG, AS IT SHIPPED ════════════════════════════════════════════════
 * "Have they filled out the typeform" was decided ENTIRELY by one UNSCOPED
 * `localStorage` key. `clearAnswers()` had zero production callers and sign-out
 * did not call it. So on a SHARED BROWSER:
 *
 *   1. Creator A answers the form on /pricing/decide and signs out.
 *   2. Creator B signs in. B has NEVER filled the form out.
 *   3. B silently SKIPS the form and is shown CREATOR A'S EARNINGS PROJECTION,
 *      under a line reading "Based on the numbers you gave us on <date>".
 *
 * A fact about a BROWSER was standing in for a fact about a PERSON. The fix is
 * two levers that fail differently: the key carries the user id, and
 * `User.earningsAnsweredAt` records on the SERVER that a person finished.
 *
 * This file renders the real page for the three-step story above.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({
  current: new URLSearchParams(""),
}));
const mockSignOut = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: mockSignOut }));

import PricingDecidePage from "@/app/pricing/decide/page";
import {
  ANSWERS_KEY,
  answersKeyFor,
} from "@/components/pricing/flow/storage";

const A = "user_creator_a";
const B = "user_creator_b";

const FIRST_QUESTION = "How many videos do you make in a day?";

/** A completed answer set, exactly as `<EarningsFlow />` writes one. */
const completedSet = () =>
  JSON.stringify({
    v: 2,
    needs: { posted: 150, edited: 0, boosted: 0, deals: 2 },
    answers: {
      videosPerDay: 5,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
    },
    answeredAt: new Date().toISOString(),
  });

/**
 * GET /api/user/plan for one signed-in creator. `userScope` is the id the page
 * scopes storage by; `earningsAnsweredAt` is the durable server fact.
 */
function planFetch(userScope: string, earningsAnsweredAt: string | null) {
  return vi.fn(async (_url: unknown, init?: { method?: string }) => {
    if (init?.method === "POST") return { ok: true, json: async () => ({ ok: true }) };
    return {
      ok: true,
      json: async () => ({
        needsDecision: true,
        trial: { trialEndsAt: "2026-08-01T00:00:00.000Z", isTrialing: false },
        userScope,
        earningsAnsweredAt,
      }),
    };
  });
}

beforeEach(() => {
  mockReplace.mockReset();
  mockSignOut.mockClear();
  searchParamsRef.current = new URLSearchParams("");
  window.localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("the shared browser", () => {
  it("⛳ creator B, who has never answered, is NOT shown creator A's projection", async () => {
    // Creator A's completed set, under A's own key — where it lands the moment
    // A finishes the form while signed in.
    window.localStorage.setItem(answersKeyFor(A), completedSet());

    // B signs in on the same browser. B's server record is null: this person
    // has never finished the form anywhere, on any device.
    vi.stubGlobal("fetch", planFetch(B, null));
    render(<PricingDecidePage />);

    // ⛳ THE ASSERTION THE OLD PAGE FAILED. B gets the questions.
    expect(await screen.findByText(FIRST_QUESTION)).toBeTruthy();
    // And is never told these are numbers they gave us.
    expect(screen.queryByText(/Based on the numbers you gave us/)).toBeNull();
  });

  it("creator A, on the same browser, still goes straight to the cards", async () => {
    // The other half: scoping must not re-interrogate the person it belongs to.
    window.localStorage.setItem(answersKeyFor(A), completedSet());
    vi.stubGlobal("fetch", planFetch(A, "2026-09-01T00:00:00.000Z"));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
  });

  it("signing out clears the anonymous set the next person would have adopted", async () => {
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", planFetch(A, "2026-09-01T00:00:00.000Z"));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");

    // The page adopts the unclaimed anonymous set on read — that is the owner's
    // landing→decide continuity — and consumes it, so it is already gone.
    await waitFor(() =>
      expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull(),
    );
    expect(window.localStorage.getItem(answersKeyFor(A))).not.toBeNull();
  });
});

describe("the landing→decide continuity the owner asked for", () => {
  it("a visitor who answered while logged out is not asked again", async () => {
    // Owner: *"The only exception to this is if, in local storage, it's marked
    // as if a creator has already filled it out on the landing page."* The
    // landing page has no user id, so that write is anonymous.
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", planFetch(A, null));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
  });

  it("but that anonymous set is single-use — the NEXT account gets the form", async () => {
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", planFetch(A, null));
    const first = render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    await waitFor(() =>
      expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull(),
    );
    first.unmount();

    vi.stubGlobal("fetch", planFetch(B, null));
    render(<PricingDecidePage />);
    expect(await screen.findByText(FIRST_QUESTION)).toBeTruthy();
  });
});

describe("the server fact, and what it is allowed to do", () => {
  it("⛔ a server date NEVER skips the form on its own", async () => {
    // A creator who answered on their laptop opens this page on their phone:
    // the server has the DATE, this browser has no ANSWERS. Only a timestamp is
    // stored server-side (owner ruling — the answers stay local), so letting
    // the date skip would put GENERIC plan ceilings on the cards under "Based
    // on the numbers you gave us on 12 Mar". We ask again instead.
    vi.stubGlobal("fetch", planFetch(A, "2026-09-01T00:00:00.000Z"));
    render(<PricingDecidePage />);

    expect(await screen.findByText(FIRST_QUESTION)).toBeTruthy();
  });

  it("and it says WHY it is asking, instead of pretending this is their first time", async () => {
    vi.stubGlobal("fetch", planFetch(A, "2026-09-01T00:00:00.000Z"));
    render(<PricingDecidePage />);
    await screen.findByText(FIRST_QUESTION);

    expect(
      screen.getByText(
        "You've answered these before. They save in your browser, not your account, so this device needs them again.",
      ),
    ).toBeTruthy();
  });

  it("a genuine first-timer gets no such note", async () => {
    vi.stubGlobal("fetch", planFetch(B, null));
    render(<PricingDecidePage />);
    await screen.findByText(FIRST_QUESTION);

    expect(screen.queryByText(/You've answered these before/)).toBeNull();
  });
});

describe("a payload that cannot identify the visitor", () => {
  it("falls back to the anonymous key rather than trapping somebody who answered", async () => {
    // The fetch failed, or this is a read-only "View as" (which returns before
    // the id is attached). Re-interrogating on a network flake is the wrong
    // failure; reading the anonymous key is exactly what this page always did.
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
  });

  it("and writes nothing under anybody's id", async () => {
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");

    expect(window.localStorage.getItem(answersKeyFor(A))).toBeNull();
    expect(window.localStorage.getItem(answersKeyFor(B))).toBeNull();
  });
});
