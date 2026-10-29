// @vitest-environment jsdom
/**
 * /pricing/decide shows the plan cards directly, and always offers "Log out".
 *
 * Owner, 2026-10-23: *"remove the typeform from everywhere"*, and, stuck on
 * this page after an expired trial: *"allow me to log out"*. The page is
 * shell-less (no sidebar), so before this it had no exit at all for a walled
 * user, and it put a ten-question questionnaire in front of the cards.
 *
 * Replaces decide-typeform-identity.component.test.tsx, whose subject (whose
 * stored answers skip the questionnaire) no longer exists. Its two assertions
 * about behaviour that still exists are kept below: creator B never sees
 * creator A's numbers, and nobody adopts an old anonymous answer set.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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
// 2026-10-23 ruling: the questionnaire's storage module is deleted, so the
// keys it wrote are spelled out here; old browsers still hold them.
const ANSWERS_KEY = "ripple.earnings.answers";
const answersKeyFor = (userId: string) => `${ANSWERS_KEY}:${userId}`;

const A = "user_creator_a";
const B = "user_creator_b";
const FIRST_QUESTION = "How many videos do you make in a day?";

/** A completed answer set, exactly as the old questionnaire wrote one. */
const completedSet = (answeredAt = new Date().toISOString()) =>
  JSON.stringify({
    v: 2,
    needs: { posted: 150, edited: 0, boosted: 0, deals: 2 },
    answers: {
      videosPerDay: 5,
      basePayPerVideo: 25,
      minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
    },
    answeredAt,
  });

function planFetch(payload: Record<string, unknown>) {
  return vi.fn(async (_url: unknown, init?: { method?: string }) => {
    if (init?.method === "POST") return { ok: true, json: async () => ({ ok: true }) };
    return {
      ok: true,
      json: async () => ({
        needsDecision: true,
        trial: { trialEndsAt: "2026-08-01T00:00:00.000Z", isTrialing: false },
        ...payload,
      }),
    };
  });
}

/** Nothing the questionnaire used to put on this page. */
function expectNoQuestionnaire() {
  expect(screen.queryByText(FIRST_QUESTION)).toBeNull();
  expect(screen.queryByTestId("pricing-decide-flow")).toBeNull();
  expect(document.querySelector("[data-flow-screen]")).toBeNull();
  const text = document.body.textContent ?? "";
  expect(text).not.toMatch(/numbers you gave us/i);
  expect(text).not.toMatch(/answered these before/i);
  expect(text).not.toMatch(/Still about right/);
  expect(text).not.toMatch(/You'd make/);
  expect(text).not.toMatch(/Make up to/);
  expect(text).not.toMatch(/is full at/);
  expect(text).not.toMatch(/active Deals/i);
}

async function clickLogOut() {
  fireEvent.click(await screen.findByRole("button", { name: "Log out" }));
  await waitFor(() =>
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/login" }),
  );
}

beforeEach(() => {
  mockReplace.mockReset();
  mockSignOut.mockClear();
  searchParamsRef.current = new URLSearchParams("");
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("the cards show directly, with their generic content", () => {
  it("a first-timer (no server record, nothing stored) gets the cards, not the questions", async () => {
    vi.stubGlobal("fetch", planFetch({ userScope: B, earningsAnsweredAt: null }));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expect(screen.getByText("Downgrade to Pro")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("a returning user with saved answers gets the same generic cards", async () => {
    window.localStorage.setItem(answersKeyFor(A), completedSet());
    vi.stubGlobal(
      "fetch",
      planFetch({ userScope: A, earningsAnsweredAt: "2026-09-01T00:00:00.000Z" }),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("a returning user on a new device (server date, no local answers) gets the cards", async () => {
    vi.stubGlobal(
      "fetch",
      planFetch({ userScope: A, earningsAnsweredAt: "2026-09-01T00:00:00.000Z" }),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("stale saved answers no longer pull the questions back", async () => {
    window.localStorage.setItem(
      ANSWERS_KEY,
      completedSet(new Date(Date.now() - 200 * 864e5).toISOString()),
    );
    vi.stubGlobal("fetch", planFetch({ userScope: A, earningsAnsweredAt: null }));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("creator B, on creator A's browser, is never shown A's numbers", async () => {
    window.localStorage.setItem(answersKeyFor(A), completedSet());
    vi.stubGlobal("fetch", planFetch({ userScope: B, earningsAnsweredAt: null }));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("a failed plan fetch still lands on the cards", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(<PricingDecidePage />);

    expect(await screen.findByText("Keep Max")).toBeTruthy();
    expectNoQuestionnaire();
  });

  it("the Creator Catalyst trial offer leads with its own actions, not the questions", async () => {
    vi.stubGlobal(
      "fetch",
      planFetch({ creatorTrialOfferAvailable: true, trial: { trialEndsAt: null } }),
    );
    render(<PricingDecidePage />);

    expect(
      await screen.findByRole("button", { name: "Start my free trial" }),
    ).toBeTruthy();
    expectNoQuestionnaire();
  });
});

describe("Log out is visible in every state and signs the user out", () => {
  it("while the plan is still loading", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<PricingDecidePage />);

    expect(screen.queryByText("Keep Max")).toBeNull();
    await clickLogOut();
  });

  it("while confirming a checkout (?status=success)", async () => {
    searchParamsRef.current = new URLSearchParams("status=success");
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(<PricingDecidePage />);

    await clickLogOut();
  });

  it("on the wall (needsDecision: true), where there is no other exit", async () => {
    vi.stubGlobal("fetch", planFetch({ needsDecision: true }));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");

    expect(screen.queryByText("Not now, back to my dashboard")).toBeNull();
    await clickLogOut();
  });

  it("on a visit nobody forced (needsDecision: false)", async () => {
    vi.stubGlobal(
      "fetch",
      planFetch({
        needsDecision: false,
        trial: { trialEndsAt: "2026-11-01T00:00:00.000Z", isTrialing: true },
      }),
    );
    render(<PricingDecidePage />);
    await screen.findByText("Not now, back to my dashboard");

    await clickLogOut();
  });

  it("on the Creator Catalyst trial offer", async () => {
    vi.stubGlobal(
      "fetch",
      planFetch({ creatorTrialOfferAvailable: true, trial: { trialEndsAt: null } }),
    );
    render(<PricingDecidePage />);
    await screen.findByRole("button", { name: "Start my free trial" });

    await clickLogOut();
  });

  it("for the community and retired-free cohorts", async () => {
    vi.stubGlobal("fetch", planFetch({ communityFunded: true }));
    const first = render(<PricingDecidePage />);
    await screen.findByText("Choose Max");
    await clickLogOut();
    first.unmount();

    mockSignOut.mockClear();
    vi.stubGlobal("fetch", planFetch({ trial: { trialEndsAt: null } }));
    render(<PricingDecidePage />);
    await screen.findByText("Choose Max");
    await clickLogOut();
  });

  // 2026-10-23 ruling: no code reads the old answer set any more, so the next
  // person on this browser adopts nothing; sign-out has nothing to clear.
  it("an old anonymous answer set is never adopted, before or after Log out", async () => {
    window.localStorage.setItem(ANSWERS_KEY, completedSet());
    vi.stubGlobal("fetch", planFetch({ userScope: A }));
    const first = render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    expectNoQuestionnaire();

    await clickLogOut();
    first.unmount();

    vi.stubGlobal("fetch", planFetch({ userScope: B }));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    expectNoQuestionnaire();
  });
});

/* Review findings F1, F2, F4 on the 2026-10-23 Log out. */
describe("Log out keeps one place and one line, and survives a failed sign-out", () => {
  const COLUMN = "max-w-[1080px]";

  it("never wraps: it sits straight in the header row and does not break its text (F1)", async () => {
    vi.stubGlobal(
      "fetch",
      planFetch({ creatorTrialOfferAvailable: true, trial: { trialEndsAt: null } }),
    );
    render(<PricingDecidePage />);
    await screen.findByRole("button", { name: "Start my free trial" });

    const button = screen.getByRole("button", { name: "Log out" });
    expect(button.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(button.className).toMatch(/\bshrink-0\b/);
    expect(button.parentElement?.className).toMatch(/\bjustify-between\b/);
  });

  it("is in the same column, at the same inset, while loading and once loaded (F2)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const loading = render(<PricingDecidePage />);
    const early = await screen.findByRole("button", { name: "Log out" });
    const earlyColumn = early.closest(`[class*="${COLUMN}"]`) as HTMLElement | null;
    expect(earlyColumn).not.toBeNull();
    expect(earlyColumn!.className).toMatch(/\bpx-6\b/);
    expect(earlyColumn!.className).toMatch(/\bpt-12\b/);
    expect(earlyColumn!.className).toMatch(/\bsm:pt-16\b/);
    loading.unmount();

    vi.stubGlobal("fetch", planFetch({ needsDecision: true }));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");
    const late = screen.getByRole("button", { name: "Log out" });
    const lateColumn = late.closest(`[class*="${COLUMN}"]`) as HTMLElement | null;
    expect(lateColumn).not.toBeNull();
    expect(lateColumn!.className).toMatch(/\bpx-6\b/);
    expect(lateColumn!.parentElement?.className).toMatch(/\bpy-12\b/);
    expect(lateColumn!.parentElement?.className).toMatch(/\bsm:py-16\b/);
  });

  it("a sign-out that fails leaves Log out usable, so the walled user can try again (F4)", async () => {
    mockSignOut.mockRejectedValueOnce(new Error("network"));
    vi.stubGlobal("fetch", planFetch({ needsDecision: true }));
    render(<PricingDecidePage />);
    await screen.findByText("Keep Max");

    const button = screen.getByRole("button", { name: "Log out" }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button.disabled).toBe(false));

    await clickLogOut();
    expect(mockSignOut).toHaveBeenCalledTimes(2);
  });
});
