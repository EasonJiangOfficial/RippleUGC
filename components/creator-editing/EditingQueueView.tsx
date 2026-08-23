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
import { Scissors, Trash2, UploadCloud } from "lucide-react";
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
import { useToast } from "@/lib/toast-context";
import type { EditingQueueRow } from "@/app/api/creator/editing-queue/route";
import {
  CREATOR_EDITING_STATE_META,
  EDITING_TABS,
  EDITING_TAB_LABEL,
  WITHDRAW_DONE,
  WITHDRAW_LABEL,
  canWithdraw,
  editingTab,
  rowLabel,
  stateNote,
  type CreatorEditingState,
  type EditingTab,
} from "@/components/creator-editing/editing-queue-format";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";

interface QueuePayload {
  readonly visible: boolean;
  readonly editorName: string | null;
  /** FALSE until the org assigns someone. Decides send vs ask, never the page. */
  readonly hasAssignedEditor: boolean;
  readonly orgs: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly rows: readonly EditingQueueRow[];
}

const EMPTY: QueuePayload = {
  visible: true,
  editorName: null,
  hasAssignedEditor: false,
  orgs: [],
  rows: [],
};

/**
 * The headings, and which states file under each.
 *
 * No section carries a tab of its own. Which tab a block appears under is
 * derived from the state ON THE ROW by `editingTab`, so a section cannot end up
 * under a tab its own rows disagree with.
 */
const SECTIONS: ReadonlyArray<{
  readonly key: string;
  readonly heading: (n: number) => string;
  readonly blurb: string;
  readonly states: readonly CreatorEditingState[];
  readonly attention?: boolean;
}> = [
  {
    key: "waiting-on-you",
    heading: (n) => `Waiting on you (${n})`,
    blurb:
      "These posts will not publish until you pick a video. Use the edited cut, ask for changes, or keep the one you filmed.",
    states: ["DELIVERED"],
    attention: true,
  },
  {
    key: "ready-to-send",
    heading: (n) => `Ready to send (${n})`,
    blurb:
      "Your clips are attached and nothing has left yet. Send them when you are happy with what is in there.",
    states: ["READY_TO_SEND"],
    attention: true,
  },
  {
    key: "with-your-editor",
    heading: (n) => `With your editor (${n})`,
    blurb:
      "Ripple holds these posts until the finished video is back, so your raw clips never publish by accident.",
    states: ["AWAITING_EDITOR", "EDITOR_WORKING", "REVISING"],
  },
  {
    key: "finished",
    heading: (n) => `Finished (${n})`,
    // Covers BOTH done states, so it cannot claim a cut is queued to publish
    // on a row that already published (or was cancelled) months ago.
    blurb: "Your editor is done with these and nothing is waiting on you.",
    states: ["IN_USE", "EDITOR_FINISHED"],
  },
];

function TabBar({
  active,
  counts,
  onPick,
}: {
  active: EditingTab;
  counts: Record<EditingTab, number>;
  onPick: (tab: EditingTab) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Editing jobs"
      data-testid="editing-tabs"
      className="mt-6 inline-flex rounded-md border border-themed bg-[var(--surface)] p-0.5"
    >
      {EDITING_TABS.map((tab) => {
        const on = tab === active;
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={on}
            data-testid={`editing-tab-${tab}`}
            onClick={() => onPick(tab)}
            className={[
              "min-h-11 rounded-md px-3 text-control font-medium sm:min-h-8",
              "transition-colors duration-state ease-state",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
              on
                ? "bg-[var(--surface-secondary)] text-themed shadow-[inset_0_0_0_1px_var(--glass-border)]"
                : "text-themed-muted hover:text-themed",
            ].join(" ")}
          >
            {EDITING_TAB_LABEL[tab]} ({counts[tab]})
          </button>
        );
      })}
    </div>
  );
}

/**
 * The status marker, ported from V2 unchanged in form: a 7px square in the
 * state's tone plus a micro-caps mono label. No filled pill. Colour is a token
 * so it survives both themes, and the label carries the meaning on its own so
 * nothing is said by colour alone.
 */
function StateMarker({ state }: { state: CreatorEditingState }) {
  const meta = CREATOR_EDITING_STATE_META[state];
  return (
    <div className="flex items-center gap-2" data-testid="editing-state">
      <div className={`h-[7px] w-[7px] shrink-0 bg-current ${meta.tone}`} />
      <span
        className={`font-mono text-[11px] uppercase tracking-wide ${meta.tone}`}
      >
        {meta.label}
      </span>
    </div>
  );
}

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

function Block({
  row,
  attention,
  impersonating,
  onChanged,
}: {
  row: EditingQueueRow;
  attention?: boolean;
  impersonating: boolean;
  onChanged: () => void;
}) {
  const meta = [row.campaignName, row.editorName]
    .filter((v): v is string => Boolean(v))
    .join(" · ");

  return (
    <li
      data-testid="editing-block"
      data-post-id={row.id}
      data-state={row.state}
      className={[
        "rounded-xl border border-themed bg-[var(--surface)] p-4",
        // The attention edge restates the "Waiting on you" heading above it, so
        // no meaning is carried by colour alone.
        attention ? "shadow-[inset_2px_0_0_var(--color-warning)]" : "",
      ].join(" ")}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <StateMarker state={row.state} />
        <Link
          href={`/posts/${row.id}`}
          data-testid="editing-block-post-link"
          className="shrink-0 text-label font-medium text-[var(--link)] hover:underline"
        >
          Open the post
        </Link>
      </div>

      <p className="mt-2 text-body-sm font-medium text-themed">{rowLabel(row)}</p>
      <p className="mt-1 text-caption leading-relaxed text-themed-muted">
        {stateNote(row.state, row)}
      </p>
      {meta ? (
        <p className="text-mono-data mt-1.5 text-themed-dim">{meta}</p>
      ) : null}

      {impersonating ? (
        <p
          className="mt-3 text-label leading-relaxed text-themed-dim"
          data-testid="editing-impersonation-notice"
        >
          You are viewing this account read only, so the choice has to be made
          by the creator.
        </p>
      ) : (
        <>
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
                hasVideo={Boolean(row.videoId)}
                size="panel"
                onUpdated={onChanged}
              />
            </div>
          ) : null}
          {canWithdraw(row.state) ? (
            <WithdrawButton postId={row.id} onDone={onChanged} />
          ) : null}
        </>
      )}
    </li>
  );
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
function SubmitPanel({
  editorName,
  onSent,
}: {
  editorName: string | null;
  onSent: () => void;
}) {
  const toast = useToast();
  const inputId = useId();
  const [open, setOpen] = useState(false);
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
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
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

  return (
    <section className="mt-6" data-testid="editing-submit">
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
        onClick={() => setOpen(false)}
        className="relative mt-2 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
      >
        Cancel
      </button>
    </section>
  );
}

export function EditingQueueView() {
  const { impersonating } = useImpersonationStatus();
  const [data, setData] = useState<QueuePayload>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  /** `null` until the creator picks one, so the default can follow the counts. */
  const [tab, setTab] = useState<EditingTab | null>(null);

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

  const { rows, editorName } = data;
  const who = editorName ?? "your editor";
  const counts: Record<EditingTab, number> = { IN_PROGRESS: 0, DONE: 0 };
  for (const row of rows) counts[editingTab(row.state)] += 1;
  // The landing tab follows the work, not a constant: a creator whose jobs are
  // all finished would otherwise open an empty "In progress" tab and read it as
  // "my page is broken" while the rows sit one click away.
  const activeTab: EditingTab =
    tab ?? (counts.IN_PROGRESS === 0 && counts.DONE > 0 ? "DONE" : "IN_PROGRESS");

  return (
    <SendClipsAccessProvider>
      <div
        className="mx-auto w-full max-w-3xl px-4 py-8"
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
          <TabBar active={activeTab} counts={counts} onPick={setTab} />
        ) : null}

        {rows.length > 0 && counts[activeTab] === 0 ? (
          <p
            data-testid="editing-tab-empty"
            className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-6 text-caption leading-relaxed text-themed-muted"
          >
            {activeTab === "DONE"
              ? "No finished jobs yet. A job lands here once your editor is done with it."
              : "Nothing is in progress. Everything you sent has come back and is on its post."}
          </p>
        ) : null}

        {SECTIONS.map((section) => {
          // Filtered per ROW, not per section: the tab is derived from the
          // state on the row itself, so a section can never show up under a tab
          // its rows do not belong to, and adding a state to a section cannot
          // silently drag it across the boundary.
          const items = rows.filter(
            (r) =>
              section.states.includes(r.state) &&
              editingTab(r.state) === activeTab,
          );
          if (items.length === 0) return null;
          return (
            <section
              key={section.key}
              className="mt-8"
              data-testid={`editing-${section.key}`}
            >
              <h2 className="text-body-sm font-medium text-themed">
                {section.heading(items.length)}
              </h2>
              <p className="mt-1 max-w-prose text-caption leading-relaxed text-themed-muted">
                {section.blurb}
              </p>
              <ul className="mt-3 space-y-3">
                {items.map((row) => (
                  <Block
                    key={row.id}
                    row={row}
                    attention={section.attention}
                    impersonating={impersonating}
                    onChanged={() => void load()}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </SendClipsAccessProvider>
  );
}
