"use client";

/**
 * The `/editing` queue — out at the editor, and back from the editor.
 *
 * ═══ IT IS A VIEW. THERE IS NOTHING TO SYNC. ═══════════════════════════════
 * Every block is one `ScheduledPost` from the one fetch this component makes
 * (`GET /api/creator/editing-queue`). The planner and this page cannot
 * disagree about a job, because they are two renderings of the same row rather
 * than two stores. That is the whole reason V2's separate `EditRequest` model
 * did not come across with the design.
 *
 * ═══ DELIVERIES COME FIRST ═════════════════════════════════════════════════
 * A delivered cut the creator has not chosen HOLDS the post: it will not
 * publish until they press one of the two buttons (lib/posts/editor-hold.ts).
 * Until this page existed there was no list anywhere telling them that, so the
 * urgent section is the top of the page and the waiting section is below it.
 *
 * ═══ NO SECOND WAY TO ACCEPT ═══════════════════════════════════════════════
 * "Use this video" and "Keep my original" render through the SAME
 * `EditorDeliveryCard` the planner slideout and the post page use, which sends
 * the same `PATCH /api/posts/[id]`. No second action path was written for this
 * page, so the two surfaces can never behave differently.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Clock, Scissors } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import type { EditingQueueRow } from "@/app/api/creator/editing-queue/route";
import {
  elapsedLabel,
  inFlightStatus,
  rowLabel,
} from "@/components/creator-editing/editing-queue-format";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";

interface QueuePayload {
  readonly visible: boolean;
  readonly editorName: string | null;
  readonly inFlight: readonly EditingQueueRow[];
  readonly deliveries: readonly EditingQueueRow[];
}

const EMPTY: QueuePayload = {
  visible: true,
  editorName: null,
  inFlight: [],
  deliveries: [],
};

/** The shared block chrome. One place, so the two sections cannot drift. */
function Block({
  row,
  children,
  attention,
}: {
  row: EditingQueueRow;
  children: React.ReactNode;
  attention?: boolean;
}) {
  const meta = [row.campaignName, row.editorName]
    .filter((v): v is string => Boolean(v))
    .join(" · ");

  return (
    <li
      data-testid="editing-block"
      data-post-id={row.id}
      className={[
        "rounded-2xl border border-themed bg-[var(--surface-secondary)] p-4",
        // The attention edge restates the "Waiting on you" heading above it, so
        // no meaning is carried by colour alone.
        attention ? "shadow-[inset_2px_0_0_var(--color-warning)]" : "",
      ].join(" ")}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-themed">
          {rowLabel(row)}
        </p>
        <Link
          href={`/posts/${row.id}`}
          data-testid="editing-block-post-link"
          className="shrink-0 text-xs font-medium text-[var(--link)] hover:underline"
        >
          Open the post
        </Link>
      </div>
      {meta ? (
        <p className="mt-1 font-mono text-[11px] text-themed-dim">{meta}</p>
      ) : null}
      {children}
    </li>
  );
}

export function EditingQueueView() {
  const { impersonating } = useImpersonationStatus();
  const [data, setData] = useState<QueuePayload>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/creator/editing-queue");
      if (res.ok) setData((await res.json()) as QueuePayload);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-24">
        <RippleLoader label="Loading" />
      </div>
    );
  }

  const { deliveries, inFlight, editorName } = data;
  const nothingInFlight = deliveries.length === 0 && inFlight.length === 0;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8" data-testid="editing-page">
      <h1 className="text-2xl font-semibold text-themed">Editing</h1>
      <p className="mt-1 text-sm text-themed-muted">
        {editorName
          ? `Every post you have sent to ${editorName}: what they are working on, what has come back, and what needs you.`
          : "Every post you have sent to your editor: what they are working on, what has come back, and what needs you."}
      </p>

      {nothingInFlight ? (
        <section
          data-testid="editing-empty"
          className="mt-8 rounded-2xl border border-themed bg-[var(--surface-secondary)] p-8 text-center"
        >
          <Scissors
            className="mx-auto h-6 w-6 text-themed-dim"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-sm font-semibold text-themed">
            Nothing is with your editor right now
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-themed-muted">
            {editorName
              ? `Send raw clips to ${editorName} from a post and it appears here. You will see who has it, how long they have had it, and the finished cut the moment it comes back.`
              : "Send raw clips to your editor from a post and it appears here. You will see who has it, how long they have had it, and the finished cut the moment it comes back."}
          </p>
          <Link
            href="/posts/create"
            data-testid="editing-empty-cta"
            className="mt-4 inline-block text-sm font-medium text-[var(--link)] hover:underline"
          >
            Go to your planner
          </Link>
        </section>
      ) : null}

      {deliveries.length > 0 ? (
        <section className="mt-8" data-testid="editing-deliveries">
          <h2 className="text-sm font-semibold text-themed">
            {`Waiting on you (${deliveries.length})`}
          </h2>
          <p className="mt-1 text-sm text-themed-muted">
            These posts will not publish until you pick a video. Use the
            edited cut, or keep the one you filmed.
          </p>
          <ul className="mt-4 space-y-4">
            {deliveries.map((row) => (
              <Block key={row.id} row={row} attention>
                {row.editorDeliveredAt ? (
                  <p className="mt-2 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wide text-[var(--color-warning)]">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    {`Delivered ${elapsedLabel(row.editorDeliveredAt)}`}
                  </p>
                ) : null}
                {impersonating ? (
                  <p
                    className="mt-3 text-xs text-themed-dim"
                    data-testid="editing-impersonation-notice"
                  >
                    You are viewing this account read only, so the choice has to
                    be made by the creator.
                  </p>
                ) : (
                  <EditorDeliveryCard
                    postId={row.id}
                    editedVideo={row.editedVideo}
                    editedVideoUrl={row.editedVideoUrl}
                    currentVideoId={row.videoId}
                    onUsed={() => void load()}
                    onDismissed={() => void load()}
                  />
                )}
              </Block>
            ))}
          </ul>
        </section>
      ) : null}

      {inFlight.length > 0 ? (
        <section className="mt-8" data-testid="editing-in-flight">
          <h2 className="text-sm font-semibold text-themed">
            {`Out at your editor (${inFlight.length})`}
          </h2>
          <p className="mt-1 text-sm text-themed-muted">
            Ripple holds these posts until the finished video is back, so your
            raw clips never publish by accident.
          </p>
          <ul className="mt-4 space-y-4">
            {inFlight.map((row) => (
              <Block key={row.id} row={row}>
                <p className="mt-2 font-mono text-[11px] text-themed-muted">
                  {inFlightStatus(row)}
                </p>
                {row.editStartedAt || row.editorDeliveredAt ? null : (
                  <p className="mt-1 font-mono text-[11px] text-themed-dim">
                    {`Scheduled for ${new Date(row.scheduledAt).toLocaleDateString()}`}
                  </p>
                )}
              </Block>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
