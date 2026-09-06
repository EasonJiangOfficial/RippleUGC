/**
 * THE ONE INVARIANT BEHIND THE ONBOARDING PAGE'S DISMISS BUTTON.
 *
 * Owner, 2026-08-26: *"there should be a button to basically dismiss onboarding
 * or something That gets rid of the page"*. The page it gets rid of reports
 * LIVE state: accounts connected, a deal existing, a post published. So the
 * dismissal has to be a display preference and nothing else - the moment it
 * becomes readable as "onboarding is done", a creator who put the page away and
 * then disconnected every account is silently marked set up, and every gate
 * downstream of `nextStep` opens on a lie.
 *
 * These cases pin the separation from BOTH ends: behaviourally (a dismissed
 * roadmap answers every progress question exactly as an undismissed one does)
 * and structurally (the pure builder and the two bounce predicates never name
 * the field at all).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCreatorOnboardingRoadmap,
  creatorOnboardingBounce,
  creatorOnboardingUnfinished,
  creatorRoadmapHidden,
  creatorRoadmapPutAway,
  CREATOR_ROADMAP_PATH,
  type CreatorOnboardingSignals,
} from "../onboarding-roadmap-shared";

const SHARED_SRC = readFileSync(
  fileURLToPath(new URL("../onboarding-roadmap-shared.ts", import.meta.url)),
  "utf8",
);
const SERVER_SRC = readFileSync(
  fileURLToPath(new URL("../onboarding-roadmap.ts", import.meta.url)),
  "utf8",
);

/** Nothing connected, nothing published: every required step outstanding. */
const NOTHING_DONE: CreatorOnboardingSignals = {
  campaignCount: 0,
  driveLinked: false,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  inspirationVisited: false,
  requiresDrive: false,
  discordJoinConfigured: false,
  discordJoined: false,
  discordIndeterminate: false,
  partnerCallRequired: false,
  partnerCallSatisfied: true,
};

describe("creatorRoadmapPutAway", () => {
  it("is true only for an explicit dismissal", () => {
    expect(creatorRoadmapPutAway({ display: { celebrated: true, dismissed: true } })).toBe(true);
    expect(creatorRoadmapPutAway({ display: { celebrated: true, dismissed: false } })).toBe(false);
  });

  it("fails OPEN: an absent, null or undefined roadmap is VISIBLE, never hidden", () => {
    // A fixture, a client-side rebuild or a failed row read must never be
    // rendered as "this creator dismissed it" - that would hide the page from
    // someone who never asked for it to go away.
    expect(creatorRoadmapPutAway({ display: undefined })).toBe(false);
    expect(creatorRoadmapPutAway(null)).toBe(false);
    expect(creatorRoadmapPutAway(undefined)).toBe(false);
  });
});

/**
 * THE PREDICATE THE NAV ROW ACTUALLY ASKS (owner, 2026-09-06: *"You should be
 * able to dismiss it. This page should not stay there. Videos will always be in
 * settings."*).
 *
 * It is `creatorRoadmapPutAway` AND a finished roadmap, and the second half is
 * the whole reason it is a separate function rather than a second call site of
 * the first one. `creatorOnboardingBounce` sends an UNFINISHED creator to
 * /roadmap on every navigation; hiding the row on the bare stamp would leave
 * that creator bounced to a destination with no entry point in their own nav.
 */
describe("creatorRoadmapHidden", () => {
  const finished = { nextStep: null };
  const reopened = {
    nextStep: {
      id: "accounts" as const,
      title: "Connect your accounts",
      description: "",
      href: "/posts/create?accounts=1",
      completed: false,
      skipped: false,
    },
  };
  const away = { celebrated: true, dismissed: true } as const;
  const here = { celebrated: true, dismissed: false } as const;

  it("hides the row only for a FINISHED creator who put it away", () => {
    expect(creatorRoadmapHidden({ ...finished, display: away })).toBe(true);
    expect(creatorRoadmapHidden({ ...finished, display: here })).toBe(false);
  });

  it("SHOWS the row again the moment the roadmap re-opens", () => {
    // Dismiss at 100%, then disconnect every account. The stamp survives; the
    // live predicate does not. This is the exact pair `creatorOnboardingBounce`
    // is acting on, so the two must agree.
    expect(creatorRoadmapHidden({ ...reopened, display: away })).toBe(false);
    expect(creatorOnboardingBounce("/dashboard", reopened)).toBe(CREATOR_ROADMAP_PATH);
  });

  it("fails OPEN on an unresolved roadmap", () => {
    // A null roadmap is the Sidebar's hook before it has answered. Hiding a
    // destination on an unresolved read would flash the row away on every cold
    // navigation — and could hide it permanently on a failed fetch.
    expect(creatorRoadmapHidden(null)).toBe(false);
    expect(creatorRoadmapHidden(undefined)).toBe(false);
    expect(creatorRoadmapHidden({ ...finished, display: undefined })).toBe(false);
  });
});

describe("dismissal never touches progress", () => {
  const roadmap = buildCreatorOnboardingRoadmap(NOTHING_DONE, "LITE");
  const dismissed = {
    ...roadmap,
    display: { celebrated: true, dismissed: true } as const,
  };

  it("leaves every computed progress field byte-identical", () => {
    expect(dismissed.done).toBe(roadmap.done);
    expect(dismissed.total).toBe(roadmap.total);
    expect(dismissed.pct).toBe(roadmap.pct);
    expect(dismissed.trail).toEqual(roadmap.trail);
    expect(dismissed.nextStep).toEqual(roadmap.nextStep);
    expect(dismissed.steps).toEqual(roadmap.steps);
    expect(dismissed.navRules).toEqual(roadmap.navRules);
  });

  it("still reports onboarding as UNFINISHED", () => {
    expect(creatorOnboardingUnfinished(dismissed)).toBe(true);
  });

  it("still BOUNCES the creator back to the page they dismissed", () => {
    // This looks like a contradiction and is not. Dismissal is only offered
    // once every step is done, so an unfinished dismissed roadmap means the
    // creator UNDID something real - disconnected every account, archived the
    // deal. Bouncing them here is the correct answer: the gate never opened,
    // and the page they land on shows the honest, unfinished checklist.
    expect(creatorOnboardingBounce("/dashboard", dismissed)).toBe(CREATOR_ROADMAP_PATH);
  });
});

describe("the source-level separation", () => {
  it("buildCreatorOnboardingRoadmap never reads `display`", () => {
    const start = SHARED_SRC.indexOf("export function buildCreatorOnboardingRoadmap");
    const end = SHARED_SRC.indexOf("\nconst NAV_RULES", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(
      SHARED_SRC.slice(start, end),
      "The pure builder must stay a function of live predicates only. If it " +
        "reads `display`, a dismissal can tick a step.",
    ).not.toMatch(/\bdisplay\b/);
  });

  it("the two bounce predicates never read `display`", () => {
    const start = SHARED_SRC.indexOf("export function creatorOnboardingUnfinished");
    expect(start).toBeGreaterThan(-1);
    expect(
      SHARED_SRC.slice(start),
      "A dismissal must not decide a redirect. `nextStep` is the only input.",
    ).not.toMatch(/\bdisplay\b/);
  });

  it("/roadmap has NO put-away redirect at all — the page is a destination now", () => {
    /**
     * ⛳ MOVED 2026-09-05, and the assertion it replaces is the ruling.
     *
     * It used to demand the line
     * `if (creatorRoadmapPutAway(roadmap) && !creatorOnboardingUnfinished(roadmap))`,
     * which was the SAFER half of a ping-pong: `creatorOnboardingBounce` sends
     * an unfinished dismissed creator to /roadmap, and while the page
     * redirected on dismissal ALONE that bounce landed on a page that sent
     * them straight back (reproduced live 2026-08-31).
     *
     * Owner, shown the Max account's sidebar: *"wheres onboarding in the nav
     * bar"*, against his V2 ruling *"everyone should get the onboarding
     * roadmap page, people who are already onboarded too"*. So the redirect is
     * gone outright — which retires the ping-pong by deleting one of its two
     * halves rather than by tuning its condition.
     *
     * ⛳ AND THE 2026-09-06 RULING PUT THE ROW AND THE BUTTON BACK WITHOUT
     * PUTTING THIS BACK, which is the point of keeping this case. *"You should
     * be able to dismiss it. This page should not stay there. Videos will
     * always be in settings."* — the third sentence needs a route Settings can
     * open, so dismissal hides the NAV ROW (`creatorRoadmapHidden`) and this
     * page keeps rendering. What may never come back is a redirect that hides
     * the DESTINATION: the page is where the lesson players live.
     */
    const PAGE_SRC = readFileSync(
      fileURLToPath(new URL("../../../app/roadmap/page.tsx", import.meta.url)),
      "utf8",
    );
    const code = PAGE_SRC.slice(PAGE_SRC.indexOf("export default async function"));
    expect(code).not.toMatch(/creatorRoadmapPutAway/);
    expect(code).not.toMatch(/creatorRoadmapHidden/);
    expect(code).not.toMatch(/redirect\(\s*["'`]\/dashboard/);
    // The stamp itself is still a real thing elsewhere — this is not a claim
    // that put-away was deleted.
    expect(SHARED_SRC).toContain("export function creatorRoadmapPutAway(");
  });

  it("the server loader strips `display` before it calls the builder", () => {
    // The load-bearing line. If `display` were left in `...signals` it would be
    // handed straight to the builder.
    expect(SERVER_SRC).toContain(
      "const { effectivePlan, isTrialing: _t, display, ...signals } = loaded;",
    );
    // ⚠️ MATCHED ON THE FIRST TWO ARGUMENTS, NOT THE WHOLE CALL (2026-09-06).
    // This used to pin the literal
    // `buildCreatorOnboardingRoadmap(signals, effectivePlan, overrides)`, and
    // the third argument is incidental to the rule this case protects — it is
    // now `playable`, the overrides with unresolvable lesson ids pruned out, so
    // a deleted lesson cannot gate a step forever (onboarding-01). Pinning the
    // whole call made an unrelated, correct change look like a violation of the
    // display rule.
    //
    // What must stay true is that the builder receives `signals` — the
    // destructured rest WITHOUT `display` — and never `loaded`.
    expect(SERVER_SRC).toMatch(
      /buildCreatorOnboardingRoadmap\(\s*signals,\s*effectivePlan\s*,/,
    );
    expect(
      SERVER_SRC,
      "the builder must never be handed the raw `loaded` object — it carries `display`",
    ).not.toMatch(/buildCreatorOnboardingRoadmap\(\s*loaded\b/);
  });
});

/**
 * ⛳ BOOSTING MUST NOT EJECT A CREATOR FROM THE DEAL THEY JUST PAID FOR.
 *
 * Owner, 2026-08-31: boosting no longer waits on a partner call (*"boosted
 * status ... doesnt depend on jumping on a call"*), so a fully onboarded
 * creator who presses Boost re-armed the `partner-call` step and, before this
 * exemption, was redirected straight out of their own UGC Deal into
 * onboarding. See `isUgcDealDetailPathname`.
 *
 * ⛳ UPDATED 2026-09-01. That ORIGINAL TRIGGER IS GONE — the owner removed the
 * partner-call step entirely (*"dont make this a step for onboarding"*), so
 * pressing Boost no longer re-opens `nextStep` at all. The exemption is KEPT
 * and so is this test, for two reasons: the rule is correct on its own terms (a
 * creator is never thrown off a deal they own), and it re-arms the identical
 * dead end for ANY future step that can flip back to incomplete. The fixture
 * below therefore moved to a step that still exists — what is under test is
 * `creatorOnboardingBounce`'s pathname logic, which never cared WHICH step was
 * outstanding, only that one was.
 */
describe("a UGC Deal page is never bounced", () => {
  const outstanding = {
    nextStep: {
      id: "accounts" as const,
      title: "Connect your accounts",
      description: "",
      href: "/posts/create?accounts=1",
      completed: false,
      skipped: false,
    },
  };

  it("leaves the creator on their deal", () => {
    expect(creatorOnboardingBounce("/campaigns/cmtbwredi0031s5s4n01orle6", outstanding)).toBeNull();
  });

  it("still bounces every other page, including the deals list", () => {
    // ⛔ THE EXEMPTION IS ONE PAGE WIDE ON PURPOSE. Everything else keeps its
    // gate; only the deal a creator is standing on is spared, because that is
    // where the booking prompt lives. (`/campaigns` itself was already exempt
    // for its own, older reason — see CREATOR_ONBOARDING_BOUNCE_EXEMPT.)
    expect(creatorOnboardingBounce("/campaigns/abc/settings", outstanding)).toBe(
      CREATOR_ROADMAP_PATH,
    );
    expect(creatorOnboardingBounce("/dashboard", outstanding)).toBe(CREATOR_ROADMAP_PATH);
  });
});
