"use client";

/**
 * EditorQueueView — the /editor/queue surface (Ultra Inc 6b). Two sections:
 *   1. "Available to claim" — the org-wide pool, each row an Uber-accept button.
 *   2. "My active pool edits" — this editor's claimed tasks, a "Done — uploaded
 *      to READY" button, and the persisted VA revision note when present.
 *
 * ⚠️ "POOL" IS LOAD-BEARING IN THAT NAME, NOT DECORATION. This surface counts
 * `EditTask` rows ONLY. An editor can simultaneously hold `EditRequest` jobs
 * from /editor/marketplace — a different table, a different lifecycle, a
 * different delivery mechanism — and this page will report zero while the
 * marketplace reports two. Both are correct. The section that used to be called
 * "My active edits" read as a claim about ALL of an editor's work, which is the
 * exact confusion the owner hit; see the comment at that section.
 *
 * MONEY-FREE: renders only the pool-queue whitelist. The RAW clip lives in the
 * creator's Drive RAW folder (never imported) — the row links to the editor
 * board where the reference video + script pair the clip to the row.
 *
 * ⛔ THIS IS A TASK-CLAIM QUEUE, NOT AN APPROVAL SURFACE. It looks superficially
 * like the brand/VA approval cards and it must not converge with them: a row
 * here is work an editor takes, not a post someone judges.
 *
 * ═══ V2.1 (Signal · Grid · Klein) ══════════════════════════════════════════
 * Rows are flat `surface-card` plates — radius 0, one hairline, no lift, and no
 * per-card entry animation (a list that fades in row by row is ambience, and
 * motion here is an event only). Status is typographic: a square-edged tag with
 * a current-colour hairline in the status token, never a filled pill. Codes,
 * counts and identifiers are set in the mono data voice.
 *
 * The pool's empty state is the page's ONE poster moment (`ui/EmptyState`, the
 * near-black display surface). "You have no active edits" deliberately is NOT —
 * that is a normal working status for an editor between jobs, and two stacked
 * display panels on one page would spend the poster twice.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Clapperboard, ExternalLink, Film, Inbox } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { EditorPoolQueue, EditorPoolRow } from "@/lib/editor/pool-queue";

type PendingMap = Record<string, boolean>;

export function EditorQueueView() {
  const [queue, setQueue] = useState<EditorPoolQueue | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingMap>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/editor/queue", { cache: "no-store" });
    if (!res.ok) {
      setErrorMsg("Could not load the queue.");
      setLoading(false);
      return;
    }
    setQueue((await res.json()) as EditorPoolQueue);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (taskId: string, action: "accept" | "submit") => {
      setPending((p) => ({ ...p, [taskId]: true }));
      setErrorMsg(null);
      try {
        const res = await fetch(`/api/editor/tasks/${taskId}/${action}`, {
          method: "POST",
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          setErrorMsg(data?.error ?? "Something went wrong.");
          return;
        }
        await load();
      } finally {
        setPending((p) => ({ ...p, [taskId]: false }));
      }
    },
    [load],
  );

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel label="Loading the queue" size={28} />
      </div>
    );
  }

  const available = queue?.available ?? [];
  const claimed = queue?.claimed ?? [];

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <header>
        <h1 className="text-heading-1 text-themed">Editor queue</h1>
        <p className="mt-2 max-w-2xl text-body text-themed-muted">
          Claim a video from the shared pool, edit it, then upload the cut to the
          Drive READY folder.
        </p>
      </header>

      {errorMsg && (
        <div className="flex items-center gap-2 border border-[var(--color-danger)] px-4 py-3 text-body-sm text-[var(--color-danger)]">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> {errorMsg}
        </div>
      )}

      <section className="flex flex-col gap-3">
        <SectionHead label="Available to claim" count={available.length} />
        {available.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="Nothing to claim"
            description="The shared pool is empty. New edits land here the moment a creator's footage is marked ready."
          />
        ) : (
          available.map((row) => (
            <PoolRowCard
              key={row.id}
              row={row}
              busy={!!pending[row.id]}
              actionLabel="Claim this edit"
              onAction={() => act(row.id, "accept")}
            />
          ))
        )}
      </section>

      <section className="flex flex-col gap-3">
        {/*
          ⚠️ "MY ACTIVE EDITS" WAS A LIE BY IMPLICATION, AND THE NAME IS THE
          WHOLE BUG. Owner screenshotted this page reading "MY ACTIVE EDITS (0)
          — You have no active edits" at the same moment /editor/marketplace
          read "2 OF 6 ACTIVE JOBS". Both numbers were correct; they count
          DIFFERENT TABLES.

          This page is the ULTRA `EditTask` pool (lib/editor/pool-queue.ts →
          `prisma.editTask`): minted from planner rows by a cron, delivered by
          dropping a file into the creator's Drive READY folder, MONEY-FREE.
          The marketplace is `EditRequest` (lib/editor/request-queue.ts →
          `prisma.editRequest`): a creator PAYS for it, it carries Q14 refund
          timers, and it is delivered by a presigned upload. A third surface,
          the editor dashboard, reads `prisma.scheduledPost` by
          `editedByUserId`. Three systems, three counts.

          `app/editor/marketplace/page.tsx`'s docblock argues at length that the
          first two must stay apart — "'deliver' means two different physical
          actions" — so the fix is NOT to merge the lists here. It is to stop
          this section's name claiming a scope it does not have, and to say
          where the other work lives. Renaming is the whole change: nothing
          about what is queried moved.
        */}
        <SectionHead label="My active pool edits" count={claimed.length} />
        {claimed.length === 0 ? (
          <div className="surface-card flex flex-col gap-1.5 p-5 text-body-sm text-themed-muted">
            <span className="inline-flex items-center gap-3">
              <Film className="h-5 w-5 shrink-0" aria-hidden="true" />
              You have no active edits from this pool.
            </span>
            <span>
              Jobs you claimed in the{" "}
              <Link
                href="/editor/marketplace"
                className="font-medium text-[var(--color-primary)] hover:underline"
              >
                editing marketplace
              </Link>{" "}
              are separate work and are counted there.
            </span>
          </div>
        ) : (
          claimed.map((row) => (
            <PoolRowCard
              key={row.id}
              row={row}
              busy={!!pending[row.id]}
              actionLabel="Done: uploaded to READY"
              onAction={() => act(row.id, "submit")}
            />
          ))
        )}
      </section>
    </div>
  );
}

/** Micro-caps mono section label. The count is a figure, so it is tabular. */
function SectionHead({ label, count }: { label: string; count: number }) {
  return (
    <h2 className="font-mono text-micro uppercase text-themed-muted">
      {label} <span className="tabular-nums">({count})</span>
    </h2>
  );
}

function PoolRowCard({
  row,
  busy,
  actionLabel,
  onAction,
}: {
  row: EditorPoolRow;
  busy: boolean;
  actionLabel: string;
  onAction: () => void;
}) {
  const brand = row.campaign?.brandName;
  const ref = row.referenceVideo;
  return (
    <div className="surface-card flex flex-col gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {/*
              ⚠️ `--accent` MUST NOT APPEAR HERE, in any position. It is a
              SURFACE token (`--accent: var(--surface-hover)`, app/globals.css)
              — as text it paints the label in the hover-background colour, and
              even as the 15%-alpha WASH that used to sit behind this code it
              was a background the label then had to survive. V2.1 drops the
              wash entirely: the code is a TAG — 1px current-colour border, 2px
              radius, transparent fill (visual spec § Status) — in Klein, which
              is what every other identifier-as-link in this app resolves to.
              Guarded repo-wide by
              app/__tests__/accent-token-is-not-a-text-colour.test.ts.
            */}
            <span className="inline-flex items-center rounded-sm border border-current px-2 py-0.5 font-mono text-micro tabular-nums text-[var(--color-primary)]">
              {row.rugcCode}
            </span>
            <span className="truncate text-body-sm font-medium text-themed">
              {row.creator.name ?? "Creator"}
            </span>
            {row.footageReadyAt && (
              <span className="inline-flex items-center gap-1.5 rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase text-[var(--color-success)]">
                <Clapperboard className="h-3 w-3" aria-hidden="true" /> Footage ready
              </span>
            )}
          </div>
          <p className="mt-1.5 truncate text-body-sm text-themed-muted">
            {row.campaign?.name ?? "Campaign"}
            {brand ? ` · ${brand}` : ""}
            {row.editRevisionCount > 0 ? ` · revision ${row.editRevisionCount}` : ""}
          </p>
        </div>
        {/*
          ⚠️ THE PRIMARY ACTION, AND THE ONE THAT WAS INVISIBLE. Its historic
          bug was `bg-[var(--accent)] text-white` — `--accent` resolves to
          `--surface-hover` (near-white in Day), so white-on-near-white measured
          ~1.24:1 and the button could not be seen at all until the visual
          capture at /review/harness/editor-queue showed it.

          It is now the canonical `ui/Button`, which paints `--color-primary`
          with `--color-primary-foreground`: Day #002FA7 / #FFFFFF = 10.69:1,
          Night #7C96FF / #0C1428 ≈ 7:1 — both far above the 4.5:1 floor, and
          both brand-theme-aware (`lib/brand-theme.ts` overrides that PAIR
          together, so a light brand primary flips the label to dark ink rather
          than going unreadable). Guarded by
          lib/__tests__/themed-text-contrast.guard.test.ts.

          `isLoading` replaces the old `busy ? "…" : label` swap, so the button
          keeps its width and shows the ripple mark instead of an ellipsis.
        */}
        <Button
          type="button"
          size="sm"
          onClick={onAction}
          isLoading={busy}
          className="shrink-0"
        >
          {actionLabel}
        </Button>
      </div>

      {row.revisionNote && (
        <div className="surface-secondary px-3 py-2 shadow-[inset_2px_0_0_var(--color-warning)]">
          <span className="font-mono text-micro uppercase text-[var(--color-warning)]">
            Changes requested
          </span>
          <p className="mt-1 text-body-sm text-themed-muted">{row.revisionNote}</p>
        </div>
      )}

      {row.script && (
        <p className="line-clamp-3 whitespace-pre-wrap text-body-sm text-themed-muted">
          {row.script}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-4">
        {/*
          ⚠️ `--color-primary`, NOT `--accent` — see the rugc-code tag above.
          `--accent` is a surface token, so link TEXT coloured with it paints in
          the hover-background colour and disappears into the card.
        */}
        {ref?.videoUrl && (
          <a
            href={ref.videoUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-body-sm text-[var(--color-primary)] hover:underline"
            data-testid="editor-queue-reference"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Reference video
          </a>
        )}
        <Link
          href={row.boardHref}
          className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted hover:text-themed hover:underline"
        >
          Open editor board
        </Link>
      </div>
    </div>
  );
}
