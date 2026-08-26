// @vitest-environment jsdom
/**
 * "Add 7 videos to Phrasly from the top trending Ai tool videos this week" —
 * the owner report of 2026-08-24, pinned as three regressions.
 *
 * ─── WHAT ACTUALLY HAPPENED ─────────────────────────────────────────────────
 * The panel answered *"Nothing specifically matched 'add' by name or text, so
 * I used the top available corpus results for this scope"* and returned seven
 * rows: two name-list videos ("TOP 5 ZESTIEST BOY NAMES") from 90 days ago,
 * and five videos belonging to three OTHER brands' campaigns — Composio,
 * Manus and Motion. The owner said *"I know theres definitly more creators and
 * videos going viral for phrasly"*.
 *
 * They were right, and it was measured read-only against production the same
 * day: Phrasly's fifteen attached creators held 117 videos posted that week,
 * the top one at 659,100 views (@wendy.studying), none with a zero view count.
 * Not one was retrieved.
 *
 * ─── THREE DEFECTS, THREE BLOCKS BELOW ──────────────────────────────────────
 *   1. The imperative verb "add" reached the CONTENT matcher, so retrieval ran
 *      `caption ILIKE '%add%'`. The verb named the tool being invoked; it was
 *      never a description of the videos wanted.
 *   2. The DEAL rung was `campaign AND niche`. The niche lives on the CREATOR
 *      (`PublicCreator.popularNicheId`) and never on the video, and 13 of
 *      Phrasly's 15 creators are tagged Study, so a prose-matched "Ai tool"
 *      narrowed the deal to ONE creator who had posted nothing that week. The
 *      subject ladder then gave up the CAMPAIGN and kept the NICHE — backwards,
 *      and the opposite of what ./ask-fallback.ts says the rule is.
 *   3. The widen-on-miss was disclosed only in prose to the model. The CONFIRM
 *      CARD — the surface that schedules these rows for posting — showed seven
 *      ordinary-looking rows and no hint that none of them matched.
 *
 * All three are unit-testable without a database: the tokenizer and the ladder
 * are pure, and the card is served its state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

import {
  isAskStopWord,
  tokenizeAskQuestion,
  tokenizeAskQuestionForNames,
} from "@/lib/inspiration/ask-intent";
import {
  askRungLabel,
  buildAskSubjectLadder,
} from "@/lib/inspiration/ask-fallback";
import { AskProposalCard } from "@/components/inspiration/AskProposalCard";

/** The question the owner typed, verbatim. */
const REPORTED_QUESTION =
  "Add 7 videos to Phrasly from the top trending Ai tool videos this week";

// ─── 1. The command verb never reaches the content matcher ──────────────────

describe("an imperative verb is an instruction, not a search term", () => {
  it('does not turn "Add" into a caption or handle predicate', () => {
    expect(tokenizeAskQuestion(REPORTED_QUESTION)).not.toContain("add");
    expect(tokenizeAskQuestionForNames(REPORTED_QUESTION)).not.toContain("add");
  });

  it("still keeps the words that DO name content", () => {
    // "phrasly" survives tokenization and is dropped later, by scope
    // resolution's `consumedTokens` — a different mechanism with a different
    // reason. Losing it here would hide a regression in that one.
    expect(tokenizeAskQuestion(REPORTED_QUESTION)).toContain("phrasly");
  });

  it("drops the whole planner-action vocabulary, not just the reported word", () => {
    // Every verb the agent's own tools expose. Each one was reachable as an
    // ILIKE predicate before this list existed.
    for (const verb of [
      "add",
      "attach",
      "schedule",
      "plan",
      "remove",
      "detach",
      "create",
      "queue",
      "select",
      "pick",
      "pull",
      "draft",
    ]) {
      expect(isAskStopWord(verb), `"${verb}" should be a stop word`).toBe(true);
    }
  });

  it("does not swallow words that could genuinely be about content", () => {
    // The file's own warning: this is a blocklist and blocklists leak. Leaking
    // the OTHER way — eating a real content word — costs recall on every ask,
    // so the boundary is pinned too.
    for (const word of ["study", "gambling", "phrasly", "hook", "essay"]) {
      expect(isAskStopWord(word), `"${word}" must stay searchable`).toBe(false);
    }
  });
});

// ─── 2. The campaign is relaxed LAST, not first ─────────────────────────────

describe("a niche narrowing the deal gets its own relaxation rung", () => {
  it("tries the deal without the niche BEFORE giving the deal up", () => {
    expect(
      buildAskSubjectLadder({
        hasDeal: true,
        hasNiche: true,
        nicheNarrowsDeal: true,
      }),
    ).toEqual(["deal", "deal-any-niche", "niche", "cross-niche"]);
  });

  it("orders the campaign ahead of the niche, which is the whole point", () => {
    const rungs = buildAskSubjectLadder({
      hasDeal: true,
      hasNiche: true,
      nicheNarrowsDeal: true,
    });
    // Both deal rungs must be exhausted before the campaign filter is dropped.
    expect(rungs.indexOf("deal-any-niche")).toBeLessThan(
      rungs.indexOf("niche"),
    );
  });

  it("adds no rung — and so no probe — when no niche narrowed the deal", () => {
    // The common ask. A second identical probe would be pure cost.
    expect(
      buildAskSubjectLadder({ hasDeal: true, hasNiche: true }),
    ).toEqual(["deal", "niche", "cross-niche"]);
    expect(
      buildAskSubjectLadder({
        hasDeal: false,
        hasNiche: false,
        nicheNarrowsDeal: true,
      }),
    ).toEqual(["any"]);
  });

  it("labels the rung so the card and the answer say which scope it was", () => {
    expect(
      askRungLabel("deal-any-niche", { label: "this week" } as never, {
        dealName: "Phrasly",
      }),
    ).toBe("Phrasly deal, any niche · this week");
  });
});

// ─── 3. A widened result is disclosed ON THE CARD ───────────────────────────

const fetchMock = vi.fn();

const WIDENED_PROPOSAL = {
  status: "pending" as const,
  kind: "add" as const,
  proposalId: "p1",
  createdAt: "2026-08-24T12:00:00.000Z",
  campaignId: null,
  batchRunId: "run-1",
  widened: true,
  items: [
    {
      ref: "p1:0",
      scheduledAt: "2026-08-25T13:00:00.000Z",
      referenceType: "PUBLIC_CREATOR_VIDEO" as const,
      referenceId: "v1",
      handle: "alexstudymode",
      thumbnailUrl: null,
      postUrl: "https://tiktok.com/1",
      postedAt: null,
      hasScript: false,
    },
  ],
  blocked: null as string | null,
};

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a padded result never renders as an ordinary one", () => {
  it("SAYS these are not matches, on the card that schedules them", async () => {
    fetchMock.mockResolvedValue(json(200, WIDENED_PROPOSAL));
    render(<AskProposalCard proposalId="p1" />);

    const notice = await screen.findByRole("status");
    // The claim that matters: these rows are not what was asked for.
    expect(notice.textContent ?? "").toMatch(/nothing .* matched/i);
    expect(notice.textContent ?? "").toMatch(/top videos in scope/i);
  });

  it("does not refuse — a labelled wider set is a legitimate answer", async () => {
    fetchMock.mockResolvedValue(json(200, WIDENED_PROPOSAL));
    render(<AskProposalCard proposalId="p1" />);

    const button = await screen.findByRole("button", {
      name: /add 1 to planner/i,
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("stays silent when retrieval actually matched", async () => {
    fetchMock.mockResolvedValue(
      json(200, { ...WIDENED_PROPOSAL, widened: false }),
    );
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByRole("button", { name: /add 1 to planner/i });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays silent on a proposal minted before the flag existed", async () => {
    const { widened: _dropped, ...legacy } = WIDENED_PROPOSAL;
    fetchMock.mockResolvedValue(json(200, legacy));
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByRole("button", { name: /add 1 to planner/i });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
