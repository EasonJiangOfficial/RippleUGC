"use client";

/**
 * `/editing` — the creator's editing surface. A PORT of V2's edit-request
 * panel onto main's post-centric substrate, including the way IN.
 *
 * ═══ WHAT CAME ACROSS FROM V2, AND WHAT DID NOT ════════════════════════════
 * ACROSS: the send form (V2's "drag in your videos like ingredients"), the
 * state vocabulary with its typographic status marker, the per-state sentence,
 * withdraw, the delivery note, the ask-for-changes round trip, and the empty
 * state.
 *
 * NOT ACROSS: `EditRequest` and its three sibling models, `credits`, the
 * `Coins` icon, "short on credits", "Buy top-up credits", the balance line,
 * the plan gate, and both "Refunded:" timeout labels. Credits are off main by
 * standing rule, and the two timeout states have nothing on main that writes
 * them — see the mapping in `editing-queue-format.ts` for why they are omitted
 * rather than reworded.
 *
 * ═══ NO SECOND SEND PATH, NO SECOND ACCEPT PATH ════════════════════════════
 * The send affordance is `RawClipsArea` + `ClipsHandoffPanel` (the multi-file
 * uploader) wrapping `SendClipsToEditorButton`, imported exactly as the planner
 * and New video mount them. So a file uploaded here goes through the SAME
 * presign/confirm route, and pressing send is the SAME
 * `PATCH /api/posts/[id] { footageAction: "HAND_OFF" }`. Accept / keep / ask
 * for changes render through the SAME `EditorDeliveryCard`. This page adds
 * exactly ONE endpoint of its own, and only because nothing on main had it:
 * `POST /api/creator/editing-queue/[id]/withdraw`.
 *
 * ⚠️ MULTI-EDITOR. A creator can hold assignments in several orgs, and the
 * choice of WHICH editor receives a submission lives on
 * `SendClipsToEditorButton` (PR #1372). It arrived here for FREE, precisely
 * because this page mounts that component rather than a copy of it. `brandId`
 * is deliberately NOT passed: the draft this page mints has no campaign, so
 * the unscoped whole-account answer is the right one and every assigned editor
 * appears in the picker. Nothing here may grow a second picker.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  Clapperboard,
  Layers,
  Scissors,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  isUploadCancelled,
  uploadVideoFile,
} from "@/lib/upload/video-upload";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { BatchSendToEditorPanel } from "@/components/posts/composer/BatchSendToEditorPanel";
import { useToast } from "@/lib/toast-context";
import type { EditingQueueRow } from "@/app/api/creator/editing-queue/route";
import {
  WITHDRAW_DONE,
  WITHDRAW_LABEL,
  canWithdraw,
  rowLabel,
  stateNote,
} from "@/components/creator-editing/editing-queue-format";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import type { EditingJobRow } from "@/lib/editing/jobs-list";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { RESOURCE_ERROR, useResource } from "@/lib/hooks/useResource";

interface QueuePayload {
  readonly visible: boolean;
  readonly editorName: string | null;
  /** FALSE until the org assigns someone. Decides send vs ask, never the page. */
  readonly hasAssignedEditor: boolean;
  readonly orgs: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly rows: readonly EditingQueueRow[];
}

/**
 * Same cadence as the planner (`PostPlannerTable` 15s). Without a live
 * re-read, a cut the editor just sent back sits in the DB while this page
 * still says the job is out, until the creator hits a full reload.
 */
export const EDITING_QUEUE_POLL_MS = 15_000;

function WithdrawButton({
  postId,
  onDone,
}: {
  postId: string;
  onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/creator/editing-queue/${postId}/withdraw`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error ?? "Couldn't pull this back.");
        return;
      }
      toast.success(WITHDRAW_DONE);
      onDone();
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      data-testid="editing-withdraw"
      className="relative mt-3 inline-flex items-center gap-1.5 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] disabled:opacity-50 after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      {WITHDRAW_LABEL}
    </button>
  );
}

/**
 * What this creator can DO to a row, drawn under it by `EditingJobsList`.
 *
 * The list itself owns no actions and knows nothing about deliveries, sends or
 * withdrawals: it takes a render slot, and this is what the creator side puts
 * in it. The editor side puts nothing in it today, which is the whole reason
 * the slot exists instead of a `viewer === "CREATOR"` branch inside the list.
 *
 * Every control here is the SAME one the planner mounts. No second accept path
 * and no second send path, exactly as before.
 */
function RowActions({
  row,
  impersonating,
  onChanged,
}: {
  row: EditingQueueRow;
  impersonating: boolean;
  onChanged: () => void;
}) {
  if (impersonating) {
    // Only worth saying on a row that WOULD have offered a choice. On every
    // other row it was a notice about nothing.
    if (row.state !== "DELIVERED" && row.state !== "READY_TO_SEND") return null;
    return (
      <p
        className="text-label leading-relaxed text-themed-dim"
        data-testid="editing-impersonation-notice"
      >
        You are viewing this account read only, so the choice has to be made by
        the creator.
      </p>
    );
  }

  // The list row already prints the state, who has it and how long they have
  // had it. `stateNote` is only worth repeating on the two rows that ASK the
  // creator for something, where the sentence explains the choice: on every
  // other row it restated the line directly above it.
  const explains = row.state === "DELIVERED" || row.state === "READY_TO_SEND";

  return (
    <>
      {explains ? (
        <p className="text-caption leading-relaxed text-themed-muted">
          {stateNote(row.state, row)}
        </p>
      ) : null}
      {row.state === "DELIVERED" ? (
        <EditorDeliveryCard
          postId={row.id}
          editedVideo={row.editedVideo}
          editedVideoUrl={row.editedVideoUrl}
          currentVideoId={row.videoId}
          onUsed={onChanged}
          onDismissed={onChanged}
          onRevisionRequested={onChanged}
        />
      ) : null}
      {row.state === "READY_TO_SEND" ? (
        <div className="mt-1">
          <SendClipsToEditorButton
            postId={row.id}
            status={row.status}
            creativePhase="FILMING"
            hasVideo={Boolean(row.videoId) || row.editAssetCount > 0}
            size="panel"
            onUpdated={onChanged}
          />
        </div>
      ) : null}
      {canWithdraw(row.state) ? (
        <WithdrawButton postId={row.id} onDone={onChanged} />
      ) : null}
    </>
  );
}

/**
 * The wire row this page already fetched, as the shared jobs list reads it.
 *
 * ⚠️ ONE MAPPING, HERE. The editor's route builds the same shape from its own
 * columns. Neither side may add a field the other cannot fill, which is what
 * keeps `EditingJobsList` a single component rather than two that drift.
 */
function toJobRow(row: EditingQueueRow): EditingJobRow {
  return {
    id: row.id,
    state: row.state,
    // The BRAND is the counterpart a creator recognises. Their editor is named
    // in the sentence under the row, so falling back to the editor keeps a
    // campaign-less draft from rendering an anonymous avatar.
    counterpartName: row.campaignName ?? row.editorName,
    counterpartImage: row.campaignLogo,
    headline: rowLabel(row),
    clipCount: row.clipCount,
    refCount: row.refCount,
    // A job that has not started has no hand-off stamp, so the schedule date is
    // the only honest "when did this appear" the row has.
    submittedAt: row.editStartedAt ?? row.scheduledAt,
    editStartedAt: row.editStartedAt,
    editorDeliveredAt: row.editorDeliveredAt,
    editClaimDueAt: row.editClaimDueAt,
    editDeliveryDueAt: row.editDeliveryDueAt,
    paused: row.paused,
    href: `/posts/${row.id}`,
    detail: row.detail,
  };
}

/**
 * "Your org has not given you an editor yet."
 *
 * ⚠️ WHO STILL REACHES THIS, AS OF 2026-08-21. The page no longer opens for an
 * unassigned creator at all (owner: *"… and also dont see the editing page"*),
 * so this is NOT the general "waiting for an editor" state any more. It is the
 * creator whose assignment was taken away while a job was still IN FLIGHT:
 * `resolveEditingPageAccess` keeps their page open so the held post is not
 * stranded, and this card is how they get an editor back.
 *
 * There is no editor picker and never will be (owner, 2026-08-19: *"actual
 * dont implament editor choosing, only allow the org to assign it to them"*).
 * One button, which tells the people who can make an assignment.
 *
 * ⚠️ NO DISABLED HAND-OFF IS RENDERED HERE, and none anywhere else either. A
 * hand-off with no assignment is refused by `PATCH /api/posts/[id]` and, worse,
 * notifies nobody even if it were not. Every send control is now HIDDEN in this
 * state, not greyed. This card is the one control the server really does accept
 * for this creator, which is why it is the only thing rendered.
 *
 * It renders only when there is an org that COULD assign: the route 409s with
 * "None of your orgs has an editor to assign" otherwise, and a button whose
 * only outcome is that sentence is worse than no button.
 */
function AskForEditorCard({ orgs }: { orgs: QueuePayload["orgs"] }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  // "A, B has editors" is the plural bug a screenshot caught. One org keeps
  // "has", several get "and" plus "have".
  const names = orgs.map((o) => o.name);
  const who =
    names.length === 0
      ? null
      : names.length === 1
        ? `${names[0]} has editors`
        : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} have editors`;

  const ask = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/creator/editing-queue/request-editor", {
        method: "POST",
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(body.error ?? "Couldn't send the request.");
        return;
      }
      setAsked(true);
      toast.success("Your org has been told you are waiting for an editor.");
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      data-testid="editing-no-editor"
      className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-5"
    >
      <h2 className="text-body-sm font-medium text-themed">
        You do not have an editor yet
      </h2>
      <p className="mt-1.5 max-w-prose text-caption leading-relaxed text-themed-muted">
        {who
          ? `${who}. Your org assigns one to you, so ask and they will pair you up. Once you have an editor you can send clips from right here.`
          : "Your org assigns editors, so ask and they will pair you up. Once you have an editor you can send clips from right here."}
      </p>
      {asked ? (
        <p
          data-testid="editing-no-editor-asked"
          className="mt-3 text-caption text-[var(--color-success)]"
        >
          Asked. You will see the send controls here as soon as someone is
          assigned to you.
        </p>
      ) : (
        <Button
          type="button"
          size="sm"
          className="mt-4"
          isLoading={busy}
          disabled={busy}
          onClick={() => void ask()}
          data-testid="editing-request-editor"
        >
          Ask for an editor
        </Button>
      )}
    </section>
  );
}

/**
 * The way IN — V2's "Send this to an editor" entry point, over main's uploader.
 *
 * Collapsed to one dashed button until pressed, exactly as V2's panel was: an
 * open drop zone at the top of a queue page is a large empty rectangle every
 * creator scrolls past, and the queue is what they came for.
 *
 * ═══ WHY THERE IS A MAIN VIDEO AS WELL AS THE CLIP TRAY ═══════════════════
 * The hand-off gate is `hasVideo: Boolean(post.videoId)` (lib/footage/workflow.ts
 * via PATCH /api/posts/[id]). `PostEditAsset` rows are EXTRA material and
 * deliberately do not touch `videoId`, so a post carrying nothing but a clip
 * tray is refused with "Upload your clips before sending them to your editor."
 * The Plan flow's clips step pairs the two for exactly this reason, and so does
 * this panel: one video through the shared `uploadVideoFile`, then as many
 * extra clips, photos and sounds as the creator wants through `RawClipsArea`.
 *
 * The draft is minted LAZILY by `ensureDraft`, on the first file and never
 * before: opening the form must not litter the planner with empty rows. That is
 * the same `POST /api/posts/draft` the planner's "+ Add" uses, and the send is
 * the same `SendClipsToEditorButton` every other surface mounts.
 */
/**
 * One answer on the "what are you sending?" screen.
 *
 * A local twin of the composer's own `PathCard`, which is not exported and is
 * welded to `NewVideoComposer`'s 4,400-line module. Six lines of markup are a
 * smaller price than a shared component and a prop contract between two files
 * that will never diverge.
 */
function SendPathCard({
  icon,
  title,
  subtitle,
  testId,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-themed bg-[var(--surface)] px-3 py-3 text-left transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
    >
      <span className="shrink-0 text-themed-dim" aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-body-sm font-medium text-themed">
          {title}
        </span>
        <span className="block text-caption text-themed-muted">{subtitle}</span>
      </span>
    </button>
  );
}

function SubmitPanel({
  editorName,
  onSent,
}: {
  editorName: string | null;
  onSent: () => void;
}) {
  const toast = useToast();
  const inputId = useId();
  /**
   * ⛳ THE TWO OPTIONS THE OWNER ASKED FOR, 2026-08-20: *"on the editing page
   * sending a new video should have 2 options, single video, or batch"*.
   *
   * `"choose"` is a SCREEN, not a toggle, for the same reason the composer's
   * "What are you making?" is one: the two answers run different flows end to
   * end — one video and its clip tray, versus a board that sorts one pile into
   * N videos — and a toggle over two flows is how a creator ends up half in
   * each. It is also the same two card NAMES the composer uses ("Just one" /
   * "Many at once"), because these are the same two answers to the same
   * question and a creator should not have to learn them twice.
   */
  const [mode, setMode] = useState<
    "closed" | "choose" | "single" | "batch"
  >("closed");
  const [postId, setPostId] = useState<string | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoName, setVideoName] = useState("");
  const [pct, setPct] = useState<number | null>(null);
  const drafting = useRef(false);

  const ensureDraft = useCallback(async (): Promise<string | null> => {
    if (postId) return postId;
    if (drafting.current) return null;
    drafting.current = true;
    try {
      const res = await fetch("/api/posts/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (!res.ok || !body.id) {
        toast.error(body.error ?? "Couldn't start a post to send.");
        return null;
      }
      setPostId(body.id);
      return body.id;
    } catch {
      toast.error("Network error starting a post.");
      return null;
    } finally {
      drafting.current = false;
    }
  }, [postId, toast]);

  const pickVideo = async (file: File) => {
    setPct(0);
    try {
      // The draft is minted alongside the upload so the clip tray below has a
      // post to hang files off the moment the video lands.
      const [{ videoId: id }] = await Promise.all([
        uploadVideoFile(file, { onProgress: setPct }),
        ensureDraft(),
      ]);
      setVideoId(id);
      setVideoName(file.name);
    } catch (err) {
      if (!isUploadCancelled(err)) toast.error("Couldn't upload that video.");
    } finally {
      setPct(null);
    }
  };

  const reset = () => {
    setPostId(null);
    setVideoId(null);
    setVideoName("");
    setMode("closed");
  };

  if (mode === "closed") {
    return (
      <button
        type="button"
        onClick={() => setMode("choose")}
        data-testid="editing-submit-open"
        className="mt-6 flex min-h-11 w-full items-center gap-2 rounded-xl border border-dashed border-themed-strong bg-[var(--surface)] px-4 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
      >
        <Scissors className="h-4 w-4 shrink-0" aria-hidden="true" />
        {editorName
          ? `Send a new video to ${editorName}`
          : "Send a new video to your editor"}
      </button>
    );
  }

  if (mode === "choose") {
    return (
      <section
        className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-4"
        data-testid="editing-submit-choose"
      >
        <h3 className="text-body-sm font-medium text-themed">
          {editorName
            ? `What are you sending ${editorName}?`
            : "What are you sending your editor?"}
        </h3>
        <p className="mt-0.5 text-caption text-themed-muted">
          Pick one. Everything ends up on the same board either way.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <SendPathCard
            icon={<Clapperboard className="h-4 w-4" />}
            title="Just one"
            subtitle="One video and its clips, step by step"
            testId="editing-submit-single"
            onClick={() => setMode("single")}
          />
          <SendPathCard
            icon={<Layers className="h-4 w-4" />}
            title="Many at once"
            subtitle="Drop every clip in and sort them into videos"
            testId="editing-submit-batch"
            onClick={() => setMode("batch")}
          />
        </div>
        <button
          type="button"
          onClick={() => setMode("closed")}
          className="relative mt-3 min-h-11 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
        >
          Cancel
        </button>
      </section>
    );
  }

  if (mode === "batch") {
    return (
      <div className="mt-6 max-w-2xl">
        <BatchSendToEditorPanel
          onSent={onSent}
          // Back to the CHOOSER, not to the collapsed button: a creator who just
          // sent a batch is the likeliest person to send another one.
          onCancel={() => setMode("choose")}
        />
      </div>
    );
  }

  return (
    <section className="mt-6 max-w-2xl" data-testid="editing-submit">
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
        <h3 className="flex items-center gap-2 text-body-sm font-medium text-themed">
          {/* Neutral, not blue: the one accent on this view is the send
              button inside RawClipsArea below (spec §6). */}
          <UploadCloud className="h-4 w-4 text-themed-dim" aria-hidden="true" />
          The video to edit
        </h3>
        <p className="mt-1 text-caption leading-relaxed text-themed-muted">
          The main file your editor cuts. Add extra clips, photos and sounds
          below.
        </p>

        {videoId ? (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-caption text-themed">
            <span
              data-testid="editing-submit-video-name"
              className="truncate font-medium"
            >
              {videoName}
            </span>
            <button
              type="button"
              onClick={() => {
                setVideoId(null);
                setVideoName("");
              }}
              className="relative text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
            >
              Remove
            </button>
          </p>
        ) : (
          <label
            htmlFor={inputId}
            className="mt-3 inline-flex min-h-11 cursor-pointer items-center rounded-md border border-themed-strong px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] sm:min-h-9"
          >
            Choose a video
          </label>
        )}
        <input
          id={inputId}
          type="file"
          accept="video/*"
          className="sr-only"
          data-testid="editing-submit-video-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void pickVideo(file);
          }}
        />
        {pct !== null ? (
          <p
            className="text-mono-data mt-2 text-themed-muted"
            data-testid="editing-submit-progress"
          >
            {`Uploading ${pct}%`}
          </p>
        ) : null}
      </div>

      <RawClipsArea postId={postId} ensurePostId={ensureDraft}>
        <SendClipsToEditorButton
          postId={postId}
          videoIdToAttach={videoId}
          ensurePostId={ensureDraft}
          creativePhase="NOT_STARTED"
          hasVideo={Boolean(videoId)}
          size="panel"
          onUpdated={() => {
            // The draft has left for the editor, so the next send needs a NEW
            // draft. Forgetting this is how a second submission would pile more
            // clips onto the post already out at the editor.
            reset();
            onSent();
          }}
        />
      </RawClipsArea>

      <button
        type="button"
        onClick={() => setMode("choose")}
        className="relative mt-2 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
      >
        Cancel
      </button>
    </section>
  );
}

export function EditingQueueView() {
  const { impersonating } = useImpersonationStatus();

  // ⚠️ THIS LOADER MUST THROW ON A NON-2xx, and that is the whole fix here.
  // It used to be `if (res.ok) setData(...)` with a `finally { setLoaded(true) }`
  // and no error branch, so a 500 or an expired session rendered the SAME page
  // as an empty queue: "Nothing is with your editor right now" / "You do not
  // have an editor" to a creator with live jobs and an assigned editor — and,
  // because the send panel hangs off `hasAssignedEditor`, no way to submit
  // either. See lib/hooks/useResource.ts.
  const loadQueue = useCallback(async (): Promise<QueuePayload> => {
    const res = await fetch("/api/creator/editing-queue");
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Request failed (${res.status})`);
    }
    return (await res.json()) as QueuePayload;
  }, []);

  const { status, data: payload, error, reload } = useResource(loadQueue);
  const load = reload;

  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    };
    const id = setInterval(tick, EDITING_QUEUE_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center py-24">
        <RippleLoader label="Loading" />
      </div>
    );
  }

  if (status === "error" || !payload) {
    return (
      <div className="mx-auto w-full max-w-7xl" data-testid="editing-page">
        <h1 className="text-heading-3 text-themed">Editing</h1>
        <section
          data-testid="editing-load-error"
          className="mt-8 rounded-xl border border-themed bg-[var(--surface)] p-8 text-center"
        >
          <h2 className="text-body-sm font-medium text-themed">
            We couldn&apos;t load your editing queue
          </h2>
          <p className="mx-auto mt-2 max-w-md text-caption leading-relaxed text-themed-muted">
            {error ?? RESOURCE_ERROR} Nothing has been lost — any job already
            with your editor is still there.
          </p>
          <Button
            variant="secondary"
            className="mt-4"
            onClick={() => void reload()}
          >
            Try again
          </Button>
        </section>
      </div>
    );
  }

  const data = payload;
  const { rows, editorName } = data;
  const who = editorName ?? "your editor";
  // The landing view is no longer a tab that can be empty while the work sits
  // one click away: the list opens on ALL, ordered by whose turn it is.
  const jobs = rows.map(toJobRow);

  return (
    <SendClipsAccessProvider>
      <div
        className="mx-auto w-full max-w-7xl"
        data-testid="editing-page"
      >
        <h1 className="text-heading-3 text-themed">Editing</h1>
        <p className="mt-1.5 max-w-prose text-body-sm text-themed-muted">
          {data.hasAssignedEditor
            ? `Send clips to ${who}, and follow every job here: who has it, what they are doing with it, and the finished cut the moment it comes back.`
            : "Send clips for editing and follow every job here: who has it, what they are doing with it, and the finished cut the moment it comes back."}
        </p>

        {/* The way in sits ABOVE the queue on purpose. The owner asked for a
            page a creator can submit from, and a send control under three
            sections of history is a control nobody finds on a full account. */}
        {impersonating ? null : data.hasAssignedEditor ? (
          <SubmitPanel editorName={editorName} onSent={() => void load()} />
        ) : data.orgs.length > 0 ? (
          <AskForEditorCard orgs={data.orgs} />
        ) : null}

        {rows.length === 0 ? (
          <section
            data-testid="editing-empty"
            className="mt-8 rounded-xl border border-themed bg-[var(--surface)] p-8 text-center"
          >
            <Scissors
              className="mx-auto h-5 w-5 text-themed-dim"
              aria-hidden="true"
            />
            <h2 className="mt-3 text-body-sm font-medium text-themed">
              Nothing is with your editor right now
            </h2>
            <p className="mx-auto mt-2 max-w-md text-caption leading-relaxed text-themed-muted">
              {data.hasAssignedEditor
                ? `Drop your clips in above and send them to ${who}. You will see who has it, how long they have had it, and the finished cut the moment it comes back.`
                : "You do not have an editor right now. Once your org assigns you one, send your clips from here and follow every job on this page."}
            </p>
            <Link
              href="/posts/create"
              data-testid="editing-empty-cta"
              className="mt-4 inline-flex min-h-11 items-center text-control font-medium text-[var(--link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
            >
              Go to your planner
            </Link>
          </section>
        ) : null}

        {rows.length > 0 ? (
          <div className="mt-8">
            <EditingJobsList
              viewer="CREATOR"
              rows={jobs}
              emptyTitle="Nothing is with your editor right now"
              emptyBody="Send your clips above and every job shows up here."
              /* ⚠️ NO `assetsEndpoint` ON THIS SIDE, AND THAT IS DELIBERATE.
                 `ReadOnlyPostDetail` hands the endpoint to `EditorClipAssets`,
                 which derives an OUTBOUND delivery tray from it, headed "Files
                 you delivered" and carrying an upload control. That is the
                 EDITOR's half of the hand-off, written in the editor's voice;
                 on the creator's page it is the wrong sentence and a write path
                 they do not own. The creator still gets the post, the caption,
                 the script, their video and the REFERENCE VIDEO, and the cut
                 their editor sent back is already on the row through
                 `EditorDeliveryCard`. A read-only file list for this side is
                 its own ticket. */
              renderRowActions={(job) => {
                const row = rows.find((r) => r.id === job.id);
                return row ? (
                  <RowActions
                    row={row}
                    impersonating={impersonating}
                    onChanged={() => void load()}
                  />
                ) : null;
              }}
            />
          </div>
        ) : null}
      </div>
    </SendClipsAccessProvider>
  );
}
