"use client";

/**
 * EditorQueueView — the /editor/queue surface (Ultra Inc 6b). Two sections:
 *   1. "Available to claim" — the org-wide pool, each row an Uber-accept button.
 *   2. "My active edits"    — this editor's claimed tasks, a "Done — uploaded to
 *      READY" button, and the persisted VA revision note when present.
 *
 * MONEY-FREE: renders only the pool-queue whitelist. The RAW clip lives in the
 * creator's Drive RAW folder (never imported) — the row links to the editor
 * board where the reference video + script pair the clip to the row.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Clapperboard, ExternalLink, Film, Inbox } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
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
        <Spinner />
      </div>
    );
  }

  const available = queue?.available ?? [];
  const claimed = queue?.claimed ?? [];

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-semibold text-[var(--foreground)]">Editor queue</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          Claim a video from the shared pool, edit it, then upload the cut to the Drive READY folder.
        </p>
      </header>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)]">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {errorMsg}
        </div>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted-foreground)]">
          Available to claim ({available.length})
        </h2>
        {available.length === 0 ? (
          <EmptyState icon={Inbox} text="Nothing to claim right now." />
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
        <h2 className="text-sm font-medium uppercase tracking-wide text-[var(--muted-foreground)]">
          My active edits ({claimed.length})
        </h2>
        {claimed.length === 0 ? (
          <EmptyState icon={Film} text="You have no active edits." />
        ) : (
          claimed.map((row) => (
            <PoolRowCard
              key={row.id}
              row={row}
              busy={!!pending[row.id]}
              actionLabel="Done — uploaded to READY"
              onAction={() => act(row.id, "submit")}
            />
          ))
        )}
      </section>
    </div>
  );
}

function EmptyState({ icon: Icon, text }: { icon: typeof Inbox; text: string }) {
  return (
    <GlassCard className="flex items-center gap-3 text-sm text-[var(--muted-foreground)]">
      <Icon className="h-5 w-5" /> {text}
    </GlassCard>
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
    <GlassCard className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {/*
              ⚠️ TEXT IS `--color-primary`, BACKGROUND IS `--accent`. They are
              NOT interchangeable and the mismatch is the whole point of this
              comment: `--accent` is a SURFACE token (`--accent:
              var(--surface-hover)`, app/globals.css:29). As a 15%-alpha
              BACKGROUND wash it is correct and intended; as `text-…` it paints
              the label in the hover-background colour, which is near-invisible
              against that very wash in BOTH themes. Guarded repo-wide by
              app/__tests__/accent-token-is-not-a-text-colour.test.ts.
            */}
            <span className="rounded bg-[var(--accent)]/15 px-2 py-0.5 font-mono text-xs text-[var(--color-primary)]">
              {row.rugcCode}
            </span>
            <span className="truncate text-sm font-medium text-[var(--foreground)]">
              {row.creator.name ?? "Creator"}
            </span>
            {row.footageReadyAt && (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--color-success)]/15 px-2 py-0.5 text-xs font-medium text-[var(--color-success)] dark:text-[var(--color-success)]">
                <Clapperboard className="h-3 w-3" /> Footage ready
              </span>
            )}
          </div>
          <p className="mt-1 truncate text-xs text-[var(--muted-foreground)]">
            {row.campaign?.name ?? "Campaign"}
            {brand ? ` · ${brand}` : ""}
            {row.editRevisionCount > 0 ? ` · revision ${row.editRevisionCount}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onAction}
          disabled={busy}
          /*
            ⚠️ THIRD instance of the same `--accent` mistake, and the worst one:
            this is the row's PRIMARY action. `--accent` resolves to
            `--surface-hover`, which is `#eaeaed` in the light theme — so
            `bg-[var(--accent)] text-[var(--accent-fill-label)]` painted white text on near-white at
            roughly 1.2:1. The button was effectively invisible in light mode
            until the visual capture at /review/harness/editor-queue showed it.
            `--color-primary` is the token every other primary action in this
            app resolves to (`.btn-primary`, app/globals.css), so this now
            matches that surface as well.

            The foreground is `--color-primary-foreground`, NOT `text-[var(--accent-fill-label)]`:
            the brand primary is user-themeable, so a hardcoded white can go
            unreadable the moment a light brand colour is chosen. That pairing
            rule has its own guard — lib/__tests__/themed-text-contrast.guard
            .test.ts — which caught this exact line on the first full run.
          */
          className="shrink-0 rounded-lg bg-[var(--color-primary)] px-3 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition disabled:opacity-60"
        >
          {busy ? "…" : actionLabel}
        </button>
      </div>

      {row.revisionNote && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[var(--color-warning)]/10 px-3 py-2 text-xs text-[var(--color-warning)]">
          <span className="font-semibold">Changes requested:</span> {row.revisionNote}
        </div>
      )}

      {row.script && (
        <p className="line-clamp-3 whitespace-pre-wrap text-xs text-[var(--muted-foreground)]">
          {row.script}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {/*
          ⚠️ `--color-primary`, NOT `--accent` — see the rugc-code badge above.
          `--accent` is a surface token, so link TEXT coloured with it paints in
          the hover-background colour and disappears into the card.
        */}
        {ref?.videoUrl && (
          <a
            href={ref.videoUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-[var(--color-primary)] hover:underline"
            data-testid="editor-queue-reference"
          >
            <ExternalLink className="h-3.5 w-3.5" /> Reference video
          </a>
        )}
        <Link
          href={row.boardHref}
          className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)] hover:underline"
        >
          Open editor board
        </Link>
      </div>
    </GlassCard>
  );
}
