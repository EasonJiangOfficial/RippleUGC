"use client";

import { useState } from "react";

import { AskProposalCard } from "@/components/inspiration/AskProposalCard";
import { AnswerWithCitations } from "@/components/inspiration/ask-shared";

/**
 * Visual-verification harness for the REAL `AskProposalCard` — not a copy.
 *
 * Every state the confirm door can be in, side by side, because four of the
 * five only exist as a RESPONSE from a server this harness must never reach
 * (`.env.local` in this repo points at the PRODUCTION database, and the
 * proposal store is Redis-backed). Same pattern as `AskPanelHarness`:
 * `window.fetch` is replaced inside a `useState` initialiser so the stub is in
 * place before the card's mount effect fires, and the route is chosen from the
 * proposal id in the URL.
 *
 * The states, and why each is here:
 *   `p-live`    the ordinary card — rows, dates, references, and the sentence
 *               saying nothing is added until they press.
 *   `p-capped`  a gate refusal shown BEFORE the button, with Confirm disabled.
 *   `p-expired` a proposal that outlived its hour: no button at all, and an
 *               offer to ask again.
 *   `p-confirm` the same card as `p-live`, pressed by the capture script, so
 *               the confirmed state is produced by the real control rather
 *               than hand-fed.
 *   `r-live`    the REMOVAL card — the creator's own empty future rows, with a
 *               tick box each and a button that names the count.
 *   `r-partial` the removal card pressed by the capture script against a door
 *               that answers 409 for one row, so the partial-failure sentence
 *               is produced by the real control.
 *   `r-expired` a removal whose every row stopped being removable: the read
 *               door drops them all and the card reads as expired.
 * Plus a plain answer with NO card, which is what a creator who is not on MAX
 * sees: the propose tool is never granted, so no proposal is ever minted.
 */

const ITEMS = [
  {
    ref: "p:0",
    scheduledAt: "2026-08-24T14:00:00.000Z",
    referenceType: "TREND_VIDEO",
    referenceId: "v1",
    handle: "phrasly.ai",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@phrasly.ai/video/1",
    postedAt: "2026-08-19T10:00:00.000Z",
    hasScript: true,
  },
  {
    ref: "p:1",
    scheduledAt: "2026-08-25T14:00:00.000Z",
    referenceType: "PUBLIC_CREATOR_VIDEO",
    referenceId: "v2",
    handle: "studywithmaya",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@studywithmaya/video/2",
    postedAt: "2026-08-20T10:00:00.000Z",
    hasScript: true,
  },
  {
    ref: "p:2",
    scheduledAt: "2026-08-26T14:00:00.000Z",
    referenceType: "TREND_VIDEO",
    referenceId: "v3",
    handle: "essayhacks",
    thumbnailUrl: null,
    postUrl: "https://www.tiktok.com/@essayhacks/video/3",
    postedAt: "2026-08-21T10:00:00.000Z",
    hasScript: false,
  },
];

/** The creator's own planner rows, as the removal read door serves them. */
const REMOVAL_ITEMS = [
  {
    postId: "post-a",
    scheduledAt: "2026-08-24T14:00:00.000Z",
    label: "phrasly hook, take 2",
    hasReference: true,
    action: "delete" as const,
  },
  {
    postId: "post-b",
    scheduledAt: "2026-08-25T14:00:00.000Z",
    label: "study routine b-roll",
    hasReference: false,
    action: "delete" as const,
  },
  {
    postId: "post-c",
    scheduledAt: "2026-08-26T14:00:00.000Z",
    label: "essay hacks, keep the slot",
    hasReference: true,
    action: "detach" as const,
  },
];

function removalBody(id: string) {
  return {
    status: "pending",
    kind: "remove",
    proposalId: id,
    createdAt: "2026-08-22T12:00:00.000Z",
    items: REMOVAL_ITEMS,
    blocked: null,
  };
}

function proposalBody(id: string, blocked: string | null) {
  return {
    status: "pending",
    proposalId: id,
    createdAt: "2026-08-22T12:00:00.000Z",
    campaignId: null,
    batchRunId: "run-harness-1",
    items: ITEMS,
    blocked,
  };
}

const ANSWER =
  "Three Phrasly videos from this week are worth rebuilding. The strongest opens on a " +
  "hard number in the first second, and the other two both cut the setup entirely.";

const REMOVAL_ANSWER =
  "Three rows on your planner have no footage and are still ahead of you. Two look " +
  "abandoned, and the third is worth keeping with a fresh reference.";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function AskProposalHarness() {
  useState(() => {
    if (typeof window === "undefined") return null;
    const original = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url.includes("/api/inspiration/ask/proposal/p-live")) {
        return json(proposalBody("p-live", null));
      }
      if (url.includes("/api/inspiration/ask/proposal/p-confirm")) {
        return json(proposalBody("p-confirm", null));
      }
      if (url.includes("/api/inspiration/ask/proposal/p-capped")) {
        return json(
          proposalBody(
            "p-capped",
            "You can post 1 more video today and this batch has 3. Take out 2, or plan the rest tomorrow.",
          ),
        );
      }
      if (url.includes("/api/inspiration/ask/proposal/r-live")) {
        return json(removalBody("r-live"));
      }
      if (url.includes("/api/inspiration/ask/proposal/r-partial")) {
        return json(removalBody("r-partial"));
      }
      if (url.includes("/api/inspiration/ask/proposal/r-expired")) {
        return json(
          {
            status: "expired",
            error:
              "This suggestion has expired, so nothing was added. Ask again and I will put a fresh one together.",
          },
          410,
        );
      }
      // One row is being published right now (409); the rest go through. This
      // is what produces the partial-failure sentence on `r-partial`.
      if (/\/api\/posts\/post-b$/.test(url)) {
        return json({ error: "This post is being published right now." }, 409);
      }
      if (/\/api\/posts\/post-[abc]$/.test(url)) {
        return json({ success: true });
      }
      if (url.includes("/api/inspiration/ask/proposal/p-expired")) {
        return json(
          {
            status: "expired",
            error:
              "This suggestion has expired, so nothing was added. Ask again and I will put a fresh one together.",
          },
          410,
        );
      }
      if (url.includes("/api/posts/batch-plan")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          items: Array<{ ref: string }>;
        };
        return json(
          {
            outcomes: body.items.map((i, n) => ({
              ref: i.ref,
              status: "planned",
              postId: `post-${n}`,
            })),
          },
          201,
        );
      }
      if (url.includes("/reference-video")) return json({ ok: true });

      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="mx-auto max-w-3xl space-y-8 p-6">
      <Section
        title="Proposed"
        note="The ordinary card. Nothing exists in the planner yet."
      >
        <AnswerWithCitations text={ANSWER} citations={[]} />
        <AskProposalCard proposalId="p-live" />
      </Section>

      <Section
        title="Confirm (pressed by the capture script)"
        note="The confirmed state, produced by the real button."
      >
        <div data-testid="proposal-confirm-target">
          <AskProposalCard proposalId="p-confirm" />
        </div>
      </Section>

      <Section
        title="Refused before the press"
        note="The write door's own sentence, and Confirm is disabled."
      >
        <AskProposalCard proposalId="p-capped" />
      </Section>

      <Section
        title="Expired"
        note="No button at all — an hour has passed and the planner may have moved."
      >
        <AskProposalCard proposalId="p-expired" />
      </Section>

      <Section
        title="Remove — proposed"
        note="The creator's own empty rows. Untick any of them before pressing."
      >
        <AnswerWithCitations text={REMOVAL_ANSWER} citations={[]} />
        <AskProposalCard proposalId="r-live" />
      </Section>

      <Section
        title="Remove — pressed, one row busy (pressed by the capture script)"
        note="One row is publishing right now and is left alone. One sentence, never three errors."
      >
        <div data-testid="removal-confirm-target">
          <AskProposalCard proposalId="r-partial" />
        </div>
      </Section>

      <Section
        title="Remove — nothing left to remove"
        note="Every row was filmed, published or sent to an editor since the card was minted."
      >
        <AskProposalCard proposalId="r-expired" />
      </Section>

      <Section
        title="Not on MAX"
        note="The propose tool is never granted, so the answer carries no card."
      >
        <AnswerWithCitations text={ANSWER} citations={[]} />
      </Section>
    </div>
  );
}

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-themed">{title}</h2>
        <p className="text-xs text-themed-dim">{note}</p>
      </div>
      {children}
    </section>
  );
}
