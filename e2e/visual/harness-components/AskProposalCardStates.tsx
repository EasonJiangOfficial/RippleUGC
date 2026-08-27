"use client";

/**
 * Visual-verification harness — every state of the REAL AskProposalCard.
 *
 * Not a copy of the card and not a mock of it: the actual component, driven
 * only through the two doors it really uses. `window.fetch` is stubbed inside a
 * `useState` initialiser so it is in place before any card's mount effect
 * fires (same pattern and the same reason as RippleAgentHarness.tsx), and it
 * dispatches on the proposal id, which is how eight cards on one page can each
 * be in a different state without any of them knowing they are in a harness.
 *
 * ⚠️ THE THREE POST-DRIVEN STATES ARE REACHED BY A REAL CLICK. `applying`,
 * `partial` and both `failed` variants only exist AFTER a confirm, so the
 * harness presses the button rather than seeding the state directly. Seeding
 * would let the card's real state machine drift away from what the screenshot
 * shows, which is exactly the class of bug a screenshot is meant to catch.
 *
 * `applying` is produced by a confirm that NEVER resolves. That is not a
 * contrived case: it is what a slow connection looks like, and it is the window
 * in which the double-click guard has to hold.
 */

import { useEffect, useRef, useState } from "react";
import { AskProposalCard } from "@/components/inspiration/AskProposalCard";
import {
  HARNESS_APPLIED_READ,
  HARNESS_CAMPAIGN_NAMES,
  HARNESS_FRESH_CONFIRM,
  HARNESS_PARTIAL_CONFIRM,
  HARNESS_PENDING_READ,
  HARNESS_POSTED_READ,
  HARNESS_SCHEDULED_READ,
  HARNESS_STALE_MESSAGE,
  type HarnessProposalCaseId,
} from "@/e2e/visual/fixtures/ask-proposal-card";

const JSON_HEADERS = { "content-type": "application/json" };

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** Never settles. The in-flight window, held open for the camera. */
const FOREVER = new Promise<Response>(() => {});

/** Each panel's id doubles as its script for the stubbed fetch. */
const CASES: readonly {
  id: HarnessProposalCaseId;
  title: string;
  note: string;
  autoConfirm?: boolean;
}[] = [
  {
    id: "pending",
    title: "pending",
    note: "The blast radius, before the click. Count, the named UGC deal, the schedule span, then every row. No price: there is no charge on main.",
  },
  {
    id: "pending-scheduled",
    title: "pending (the agent set a schedule)",
    note: "The Schedule row is the span of the instants the press posts back, read off the rows themselves — it cannot drift from what the confirm door writes.",
  },
  {
    id: "pending-posted",
    title: "pending (the blob carries phase POSTED)",
    note: "Deliberately identical to `pending`. Main has no write path for a per-row phase, so the card renders NO Stage row and NO 'already posted' warning — a warning the backend does not honour is a lie. See AskProposalCard's docblock.",
  },
  {
    id: "applying",
    title: "applying",
    note: "Confirm in flight. The list is frozen and the button is locked by a ref, not by state.",
    autoConfirm: true,
  },
  {
    id: "applied-fresh",
    title: "applied (this press added them)",
    note: "A fresh apply. Says what it did, and where the rows went.",
    autoConfirm: true,
  },
  {
    id: "applied-replay",
    title: "applied (already added)",
    note: "The read door already reports applied. A replay must never read as a fresh success.",
  },
  {
    id: "partial",
    title: "partial",
    note: "Both counts, and the failure named with the server's own reason. No retry button: the proposal is spent.",
    autoConfirm: true,
  },
  {
    id: "expired",
    title: "expired",
    note: "Grey, not red. Nothing went wrong; the door closed.",
  },
  {
    id: "failed-permanent",
    title: "failed (a rule)",
    note: "The server's message, verbatim. No button, because pressing it again cannot change a rule.",
    autoConfirm: true,
  },
  {
    id: "failed-transient",
    title: "failed (429)",
    note: "The one refusal that is true now and false later, so it is the one that keeps a button.",
    autoConfirm: true,
  },
];

function readFor(caseId: string): Response {
  if (caseId.startsWith("expired")) {
    return reply({ status: "expired", error: HARNESS_STALE_MESSAGE }, 410);
  }
  if (caseId.startsWith("applied-replay")) return reply(HARNESS_APPLIED_READ);
  // Checked BEFORE the plain pending default — "pending-scheduled" also starts
  // with "pending", and the whole point of the panel is the other blob.
  if (caseId.startsWith("pending-scheduled")) return reply(HARNESS_SCHEDULED_READ);
  if (caseId.startsWith("pending-posted")) return reply(HARNESS_POSTED_READ);
  return reply(HARNESS_PENDING_READ);
}

function confirmFor(caseId: string): Promise<Response> {
  if (caseId.startsWith("applying")) return FOREVER;
  if (caseId.startsWith("partial")) return Promise.resolve(reply(HARNESS_PARTIAL_CONFIRM));
  if (caseId.startsWith("failed-permanent")) {
    return Promise.resolve(
      reply(
        {
          error: "One of those videos isn't part of this suggestion.",
          code: "UNKNOWN_PROPOSAL_REF",
        },
        400,
      ),
    );
  }
  if (caseId.startsWith("failed-transient")) {
    return Promise.resolve(
      reply({ error: "Too many requests. Wait a moment and try again." }, 429),
    );
  }
  return Promise.resolve(reply(HARNESS_FRESH_CONFIRM));
}

/** One panel: a labelled card, pressed for real when its state needs it. */
function Case({
  id,
  title,
  note,
  autoConfirm,
}: {
  id: HarnessProposalCaseId;
  title: string;
  note: string;
  autoConfirm?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoConfirm) return;
    // The card fetches its own state, so the button does not exist yet on the
    // first frame. Poll briefly rather than guessing a delay.
    let tries = 0;
    const timer = window.setInterval(() => {
      const button = hostRef.current?.querySelector<HTMLButtonElement>(
        '[data-testid="ask-proposal-confirm"]',
      );
      if (button) {
        button.click();
        window.clearInterval(timer);
      } else if (++tries > 60) {
        window.clearInterval(timer);
      }
    }, 25);
    return () => window.clearInterval(timer);
  }, [autoConfirm]);

  return (
    // `min-w-0`: a grid item's automatic minimum size is its content's
    // min-content width, so without this the page grows to fit the longest
    // un-wrappable string instead of the 390px viewport.
    <section className="min-w-0 space-y-1.5">
      <h2 className="font-mono text-micro uppercase text-themed-dim">{title}</h2>
      <p className="text-xs leading-relaxed text-themed-muted">{note}</p>
      <div ref={hostRef}>
{/* ⛳ `campaignNames` IS PASSED AGAIN (2026-08-26). V2's summary
            block was restored on production's layout: UGC deal + Schedule.
            The third V2 row, `Stage`, was NOT rebuilt — no write path on main
            carries a per-row phase, so it would render one value forever and
            its warning sentence would be false. See the card's docblock. */}
        <AskProposalCard proposalId={id} campaignNames={HARNESS_CAMPAIGN_NAMES} />
      </div>
    </section>
  );
}

export function AskProposalCardStates({
  only,
}: {
  only?: HarnessProposalCaseId;
} = {}) {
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
      const readMatch = url.match(/\/api\/inspiration\/ask\/proposal\/([^/?]+)/);
      if (readMatch) return readFor(decodeURIComponent(readMatch[1]!));
      if (url.includes("/api/posts/batch-plan")) {
        let proposalId = "";
        try {
          proposalId = (JSON.parse(String(init?.body ?? "{}")) as { proposalId?: string })
            .proposalId ?? "";
        } catch {
          /* leave empty; falls through to the fresh-success reply */
        }
        return confirmFor(proposalId);
      }
      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-7 py-2">
      <div>
        <h1 className="text-lg font-semibold text-themed">
          {only
            ? "Ask proposal card, already posted"
            : "Ask proposal card, every state"}
        </h1>
        <p className="mt-1 text-sm leading-relaxed text-themed-muted">
          The real component, driven only through the read door and the confirm
          door. Nothing here reaches the network or the database.
        </p>
      </div>
      {(only ? CASES.filter((c) => c.id === only) : CASES).map((c) => (
        <Case key={c.id} {...c} />
      ))}
    </div>
  );
}
