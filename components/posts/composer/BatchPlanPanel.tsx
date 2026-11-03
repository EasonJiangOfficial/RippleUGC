"use client";

/**
 * BatchPlanPanel — "Batch plan vids", the third card on the composer's fork.
 *
 * Owner, 2026-08: *"a creator can plan MANY videos at once instead of one at a
 * time. Today they add rows one by one — for someone posting 3x/day that is
 * brutal."*
 *
 * ═══ WHY THIS IS NOT `BatchDriveModal` BROUGHT BACK ═══════════════════════
 * That component (1,415 lines, deleted on this epic in the dead-code sweep, and
 * still on `main`) was read carefully before this was written. Four things make
 * it the wrong thing to build on, and one thing in it was worth keeping:
 *
 *   1. IT IS A BATCH **SCHEDULER**, NOT A BATCH **PLANNER**. It will not submit
 *      without a campaign, at least one connected account, a schedule for every
 *      file, AND complete per-account TikTok privacy / YouTube title +
 *      made-for-kids compliance settings. That is the whole `POST /api/posts`
 *      contract, twenty times. What the owner asked for is the PLANNER row —
 *      which by definition has no targets, publishes nothing, and costs nothing.
 *   2. GOOGLE DRIVE IS ITS ONLY DOOR. `files` can only ever be populated by
 *      `handleScan`, so a creator with twenty files on their laptop cannot use
 *      it at all. The epic deliberately removed Drive as a REQUIREMENT.
 *   3. IT PREDATES THE CREDIT SYSTEM. There is no notion of the premium rail, no
 *      cost anywhere, and nothing that could quote a batch total before commit.
 *   4. IT IS PRE-V2 VISUALLY — `border-blue-500/40`, `bg-emerald-500/5`,
 *      `border-red-500/40` in its status helpers, which the palette ratchet
 *      (__tests__/design/no-hardcoded-palette.test.ts) fails outright.
 *
 *   WORTH KEEPING, AND KEPT: its per-file loop. Sequential, one item at a time,
 *   per-file status, a results list at the end, and a batch that survives a
 *   file failing in the middle. That mechanism is right and it is what
 *   `lib/planner/batch-plan-run.ts` implements — with the partial-failure rules
 *   moved OUT of the component so they can be tested without a DOM, which is
 *   the one thing the old component's deleted test never managed (it
 *   re-implemented the helpers inline rather than importing them, so it
 *   asserted against its own copies).
 *
 * ═══ THE SHAPE ════════════════════════════════════════════════════════════
 * ⚠️ REBUILT 2026-08-12 AROUND THE AUTO-EDIT TOGGLE. Owner, verbatim: *"it
 * should be upload your material and the user uplaods images, sounds, vids
 * whatever adn then theres a organzing tool that assigns clips to certain
 * videos so the editors know what clips to use for the video, also wheres the
 * auto editing toggle? The flow should be different if the auto editing is on
 * … I was on the bulk plan vid option, thats where the organizer should be"*.
 *
 * THE TOGGLE IS NOW SCREEN ① AND IT FORKS EVERYTHING AFTER IT. It used to be a
 * per-row checkbox on screen ②, which is why the owner could not find it: the
 * decision that determines what the uploader accepts and whether an organiser
 * exists cannot be taken after those screens.
 *
 *   AUTO-EDIT ON                        AUTO-EDIT OFF (unchanged)
 *   ① material  images/sound/video      ① source    videos, upload or Drive
 *   ② ORGANISE  material → videos       (no organiser — 1 file = 1 video)
 *   ③ plan      reference REQUIRED,     ② plan      schedule, premium mark
 *               brief, schedule
 *   ④ results                           ③ results
 *
 * ⚠️ THE OFF PATH IS DELIBERATELY THE OLD ONE, TO THE BYTE. The owner was
 * explicit that with auto-edit off bulk should behave like the single-post flow
 * repeated: one file, one row, no editor, no reference. Its payload is
 * unchanged, so nothing about it needed re-proving.
 *
 * ⚠️ AND THE MATERIAL PATH UPLOADS AT STAGING TIME, NOT DURING THE RUN. The
 * organiser assigns by STORAGE KEY, which only exists once the object does. So
 * an auto-edit batch has no phase-1 work left when the button is pressed — see
 * `BatchRunItem.assetPaths`.
 *
 * ═══ WHAT IT NEVER DOES ═══════════════════════════════════════════════════
 * It never picks accounts and it never publishes. A batch-planned row lands in
 * the planner exactly like a "+ Add" row — the creator opens it, writes the
 * caption, picks the accounts and schedules it there. Adding the platforms step
 * here would rebuild `BatchDriveModal`, and with it the reason nobody used it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Clock, Layers } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { startCreditTopup } from "@/components/credits/start-topup";
import { Card } from "@/components/shadcn/card";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { Input } from "@/components/ui/Input";
// ⚠️ THE SOURCE AND RESULTS SCREENS NOW LIVE OUTSIDE THIS FILE (2026-08). They
// were local functions here until the batch POST flow needed the identical
// staging question and the identical partial-failure list; see the docblocks on
// those two modules for why a copy was refused. Nothing about them changed —
// same markup, same testids, same copy (the one screen-specific sentence is now
// a prop).
import {
  nextStagedRef,
  type StagedItem,
} from "@/components/posts/composer/BatchSourceScreen";
import { BatchMaterialScreen } from "@/components/posts/composer/BatchMaterialScreen";
import { BatchOrganiseScreen } from "@/components/posts/composer/BatchOrganiseScreen";
import { BatchResultsScreen } from "@/components/posts/composer/BatchResultsScreen";
import { boostedBatchSummaryLine, tapBoostedSaveNotices, type BoostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import {
  discardStagedIngredients,
  stageIngredientFiles,
} from "@/lib/editor/ingredient-upload-client";
import { MAX_EDITOR_NOTES_LENGTH } from "@/components/posts/composer/ComposerAssetsStep";
import { DealEdge, DealOptionRow, NO_DEAL_LABEL } from "@/components/posts/composer/DealOptionRow";
import { SelectField, type SelectFieldOption } from "@/components/ui/SelectField";
import {
  MAX_MATERIAL_VIDEOS,
  assignMaterial,
  dropMaterial,
  newMaterialVideo,
  removeMaterialVideo,
  type MaterialVideo,
  materialBoardBlockedReason,
  type StagedMaterial,
} from "@/lib/planner/material-groups";
import {
  AutoEditGateNoticeBody,
} from "@/components/discord/AutoEditGateNotice";
import {
  useAutoEditGate,
  type AutoEditGatePayload,
} from "@/components/discord/useAutoEditGate";
import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  FOLLOW_BATCH_DEAL as FOLLOW_BATCH,
  MAX_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  batchEditCostNote,
  batchSummaryLine,
  evaluateBatchEditAssign,
  isValidReferenceUrl,
  newBatchRunId,
  spreadSchedule,
  summarizeBatch,
  type BatchEditGate,
  type BatchOutcome,
  type BatchSource,
} from "@/lib/planner/batch-plan";
import {
  runBatchPlan,
  type BatchRunDeps,
  type BatchRunItem,
  type BatchRunProgress,
} from "@/lib/planner/batch-plan-run";

// ─── Props ──────────────────────────────────────────────────────────────────

/**
 * The deal dropdowns' rows. "" is the STORED "No UGC Deal" answer (an explicit
 * override on a row), so it is a real option, never the placeholder. Deals draw
 * as `DealOptionRow`, the same row VideosStep uses; `textValue` keeps typeahead.
 * The no-deal answer is VideosStep's `DealOptionRow(null)` row too (hollow
 * tile, "No UGC deal"): owner 2026-10-29, "the ui need to match". The
 * trigger's 3px deal edge (VideosStep's `DealEdge`) rides in the row, hidden
 * in the menu and shown only inside a trigger carrying {@link DEAL_TRIGGER}.
 */
const DEAL_TRIGGER = "relative overflow-hidden pl-3 [&_[data-deal-edge]]:inline";
const NO_DEAL_OPTION: SelectFieldOption = {
  value: "",
  label: <DealOptionRow compact campaign={null} />,
  textValue: NO_DEAL_LABEL,
};
const dealOption = (c: BatchPlanCampaign): SelectFieldOption => ({
  value: c.id,
  label: (
    <DealOptionRow
      compact
      campaign={c}
      trailing={
        <span data-deal-edge className="hidden">
          <DealEdge />
        </span>
      }
    />
  ),
  textValue: c.name,
});
/** A row's default, "X (same as batch)", drawn as the batch deal's own row.
 *  The deal name leads so a narrow (390px) trigger still shows it. */
const followBatchOption = (batchDeal: BatchPlanCampaign | undefined): SelectFieldOption => {
  const text = `${batchDeal?.name ?? NO_DEAL_LABEL} (same as batch)`;
  return {
    value: FOLLOW_BATCH,
    label: (
      <DealOptionRow
        compact
        campaign={batchDeal ?? null}
        label={text}
        testId="deal-option-follow-batch"
        trailing={
          batchDeal && (
            <span data-deal-edge className="hidden">
              <DealEdge />
            </span>
          )
        }
      />
    ),
    textValue: text,
  };
};

export interface BatchPlanCampaign {
  readonly id: string;
  readonly name: string;
  readonly fulfilment?: "NORMAL" | "BOOSTED" | null;
}

export interface BatchPlanPanelProps {
  readonly campaigns: readonly BatchPlanCampaign[];
  /** Leave the batch flow, back to the Post/Plan/Batch fork. */
  readonly onBack: () => void;
  /** At least one row landed — the planner must refetch. */
  readonly onPlanned: () => void;
  /**
   * Pre-resolved allowance, for tests and the visual harness. Undefined means
   * the panel fetches `GET /api/posts/batch-plan` itself.
   */
  readonly allowance?: DayAllowance | null;
  /**
   * Pre-resolved editing gate (plan + balance + trial edits), for tests and the
   * visual harness. Undefined means the panel fetches `GET /api/editing/requests`
   * itself once the creator reaches the plan screen — the same laziness the
   * premium gate applies, for the same reason (most batches never mark a clip).
   */
  readonly editGate?: BatchEditGate | null;
  /**
   * Pre-resolved Discord membership gate. Undefined means `useAutoEditGate`
   * fetches it. Same seam, same precedent as `allowance` above.
   */
  readonly autoEditGate?: AutoEditGatePayload | null;
  /**
   * Transport overrides for the RUN, for the visual harness. Production passes
   * nothing and gets the real uploader.
   *
   * ⚠️ A SEAM, AND IT HAS PRECEDENT — `allowance` / `editGate` above carry the
   * same escape hatch for the same reason. The alternative is a harness that
   * COPIES this panel, which is what `e2e/visual/README.md` calls the drift
   * risk; the results screen is the one that shows a partial failure, so it is
   * precisely the screen a copy must not be trusted for. The real uploader
   * talks XHR to a presigned S3 URL, which no in-page `fetch` stub can reach.
   */
  readonly runDeps?: Partial<BatchRunDeps>;
  /** Opens Accounts on the Drive watcher — the real auto-post, not this scan. */
  readonly onOpenDriveAutoPost?: () => void;
}

/** `remaining: null` ⇒ uncapped (ADMIN). NOT zero — see the route's GET. */
interface DayAllowance {
  readonly limit: number | null;
  readonly remaining: number | null;
}

// ─── Local item model ───────────────────────────────────────────────────────

type Screen = "source" | "organise" | "plan" | "results";

const nextRef = nextStagedRef;

// ─── Component ──────────────────────────────────────────────────────────────

export function BatchPlanPanel({
  campaigns,
  onBack,
  onPlanned,
  allowance: providedAllowance,
  editGate: providedEditGate,
  autoEditGate: providedAutoEditGate,
  runDeps,
  onOpenDriveAutoPost,
}: BatchPlanPanelProps) {
  const toast = useToast();

  const [screen, setScreen] = useState<Screen>("source");
  const [source, setSource] = useState<BatchSource>("upload");
  const [items, setItems] = useState<readonly StagedItem[]>([]);

  // ── ⛳ THE FORK (owner, 2026-08-12: "wheres the auto editing toggle?") ────
  // Starts OFF. The creator WALKED onto this flow to plan videos; nothing they
  // did asked for an editor, and the paid path must be opted into. Same
  // reasoning, same default, as `ComposerAssetsStep` in the single-post flow.
  const [autoEdit, setAutoEdit] = useState(false);
  /** ON only: raw material, ALREADY uploaded and keyed by the server. */
  const [material, setMaterial] = useState<readonly StagedMaterial[]>([]);
  /** ON only: the videos being built out of it. Empty until "+ New video". */
  const [videos, setVideos] = useState<readonly MaterialVideo[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  /** The batch's ONE brief for the editors. Optional even with the toggle on. */
  const [notes, setNotes] = useState("");
  /**
   * ref → that row's caption. ONE map for both paths, because a row's identity
   * is a `ref` on the OFF path and a video id on the ON path, and threading the
   * caption through two different carriers is how one of them silently stops
   * being sent.
   */
  const [descByRef, setDescByRef] = useState<Readonly<Record<string, string>>>(
    {},
  );

  // ── Drive scan ──────────────────────────────────────────────────────────
  const [folderUrl, setFolderUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");

  // ── Plan screen ─────────────────────────────────────────────────────────
  const [campaignId, setCampaignId] = useState(
    campaigns.length === 1 ? campaigns[0].id : "",
  );
  const [startAt, setStartAt] = useState(() => localDatetimeIn(60));
  const [intervalHours, setIntervalHours] = useState(
    String(DEFAULT_BATCH_INTERVAL_HOURS),
  );

  /**
   * ⛳ PER-VIDEO UGC DEAL (owner, 2026-08-10: *"campaign should be adjustable
   * per video for batch upload with both plan and posting flows"*).
   *
   * ref → the deal that row chose. ABSENT means "follow the batch pick above",
   * and that absence is the whole mechanism: moving the batch deal moves every
   * row that never chose and structurally cannot touch one that did.
   *
   * ⚠️ `null` IS THE EXPLICIT "No UGC Deal" — a choice, not an absence. It used
   * to be `""`, and the falsy guard at every serialization site dropped it, so
   * the row silently inherited the batch's deal. See the identical docblock in
   * BatchPostPanel and {@link resolveRowDeal} for why that defeats the approval
   * hold rather than merely mislabelling a row.
   */
  const [dealByRef, setDealByRef] = useState<
    Readonly<Record<string, string | null>>
  >({});

  // ── The editor assignment (owner: "assigning vids for auto editing") ────
  // ⚠️ NO LONGER A PER-ROW SET. It used to be `editRefs`, a mark on individual
  // staged clips, which is what made the decision arrive too late to change the
  // flow. It is now the batch-level `autoEdit` toggle above: every video the
  // organiser produced goes to the editors, because that is the only reason
  // those videos exist.
  const [referenceUrl, setReferenceUrl] = useState("");

  // ── Run ─────────────────────────────────────────────────────────────────
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<string, BatchRunProgress>>({});
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>([]);
  // post id → the posting partner's answer for that saved row (spec §2.7).
  const [noticesByPost, setNoticesByPost] = useState<Readonly<Record<string, BoostedSaveNotice>>>({});
  const recordNotice = useCallback((postId: string, notice: BoostedSaveNotice) => setNoticesByPost(prev => ({ ...prev, [postId]: notice })), []);
  const notices = useMemo(() => Object.fromEntries(outcomes.flatMap(o => o.status === "planned" && noticesByPost[o.postId] ? [[o.ref, noticesByPost[o.postId]]] : [])), [outcomes, noticesByPost]);
  const abortRef = useRef<AbortController | null>(null);
  /**
   * ⛳ THE RUN'S LOGICAL OPERATION ID — the plan-flow half of the same
   * mechanism `BatchPostPanel` uses. Minted on the press and held CONSTANT
   * across every retry of that run, so the route recognises
   * `(userId, batchRunId, ref)` as a replay and hands back the row it already
   * created instead of planning — and charging — a second copy.
   *
   * Without it the route falls back to keying on `ref` alone. That is still
   * safe in practice (a `ref` is minted at staging time and every retry path
   * preserves it) but it is only unique WITHIN a batch, so two of one
   * creator's batches could collide. This closes that.
   *
   * A ref, not state: it must not re-render anything, and `retry` must read
   * what `start` minted rather than a value captured in a stale closure.
   */
  const batchRunIdRef = useRef<string>("");

  // ── The day cap, read BEFORE the button rather than explained after it ──
  const [allowance, setAllowance] = useState<DayAllowance | null>(
    providedAllowance ?? null,
  );
  useEffect(() => {
    if (providedAllowance !== undefined) {
      setAllowance(providedAllowance);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/posts/batch-plan");
        if (!res.ok) return;
        const body = (await res.json()) as DayAllowance;
        if (live) setAllowance(body);
      } catch {
        // A failed read leaves `allowance` null, which renders NO cap line.
        // Inventing "0 left" from a network error would block a creator who
        // has plenty of room; the server enforces the real cap regardless.
      }
    })();
    return () => {
      live = false;
    };
  }, [providedAllowance]);

  /**
   * How many planner rows this batch will mint. The ORGANISER'S videos when
   * auto-editing is on, the staged files when it is off — the one number every
   * quote, schedule and label below is computed from, so the two paths cannot
   * disagree about the size of the batch.
   */
  const rowCount = autoEdit ? videos.length : items.length;
  // ⛔ `fulfilment` RAW, DELIBERATELY — this is the MONEY flag, not the mark.
  // It is sent as `premiumRail` on every row this batch mints, and the server
  // prices it. A deal picked as Boosted but still PENDING (`boostRequestedAt`
  // set, `fulfilment` NORMAL) has been charged nothing and has no partner rail
  // behind it, so widening this to `isPartnerRailCampaign` would bill a whole
  // batch for a service that does not exist yet. The boosted MARK on the
  // campaign step is a separate read.
  const premium =
    campaigns.find((c) => c.id === campaignId)?.fulfilment === "BOOSTED";

  // ── The editing gate — plan, balance, and the trial's remaining edits ────
  // Fetched from the EXISTING creator endpoint rather than a new one. It also
  // returns the creator's requests and campaigns, which this panel ignores;
  // that is one wasted read per batch, and it is cheaper than a second gate
  // endpoint that could disagree with the one the slideout and the composer
  // already use.
  //
  // ⚠️ IT IS NO LONGER LAZY, AND IT CANNOT BE. The old comment justified
  // deferring this to the plan screen because "most batches never mark a clip".
  // The toggle is now on screen ①, so a gate that arrives on screen ③ would
  // hide the control on the only screen it exists.
  const [editGate, setEditGate] = useState<BatchEditGate | null>(
    providedEditGate ?? null,
  );
  useEffect(() => {
    if (providedEditGate !== undefined) {
      setEditGate(providedEditGate);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/editing/requests");
        if (!res.ok) return;
        const body = (await res.json()) as { gate?: BatchEditGate };
        if (live && body?.gate) setEditGate(body.gate);
      } catch {
        // A failed read leaves the gate null, which HIDES the mark entirely.
        // Fail closed: offering an editor handoff we cannot price is how a
        // creator commits to a charge nobody quoted.
      }
    })();
    return () => {
      live = false;
    };
  }, [providedEditGate]);

  const fetchedAutoEditGate = useAutoEditGate({
    enabled: providedAutoEditGate === undefined,
  });
  const autoEditGate = providedAutoEditGate ?? fetchedAutoEditGate.gate;

  /**
   * Every video the organiser produced goes to an editor — that is what the
   * toggle means. 0 with it off, and 0 is a real answer: an off batch quotes
   * nothing and can never render a credit figure.
   */
  const editCount = autoEdit ? videos.length : 0;
  const editOffer = useMemo(
    () => evaluateBatchEditAssign(editGate, editCount, isValidReferenceUrl(referenceUrl)),
    [editGate, editCount, referenceUrl],
  );
  const editCostNote = batchEditCostNote(editOffer);
  const editBlocked =
    editOffer.offered && editOffer.blocked !== null ? editOffer.blocked : null;
  // The ONE buy action on this screen: the over-limit refusal's.
  const [buyError, setBuyError] = useState<string | null>(null);
  const buyCredits = useCallback(() => {
    setBuyError(null);
    void startCreditTopup("create").then((res) => {
      if (!res.ok) setBuyError(res.error);
    });
  }, []);
  /**
   * ⛔ THE DISCORD ANSWER NO LONGER DISABLES ANYTHING.
   *
   * Owner, 2026-08-29, on a screenshot of this very panel refusing to send
   * clips: *"auto editing shoudlnt need discord connection"*. That deliberately
   * SUPERSEDES their 2026-08-14 ruling (*"for autoediting the user must be in
   * the discord server, add a check to see if theyre in there"*), under which
   * this line read `editOffer.offered && !autoEditGateClosed` and greyed the
   * toggle out for anyone unlinked.
   *
   * What survives is a NUDGE: the same shared notice, shown only when the
   * creator can act on it (`userActionable` — an outage or a broken bot of ours
   * is a support ticket, not a panel), and it refuses nothing. The server
   * agrees: neither `createEditRequest` nor `POST /api/posts/batch-plan` asks
   * about Discord any more. See lib/discord/auto-edit-gate.ts for both rulings.
   */
  const autoEditNudge =
    autoEditGate !== null && !autoEditGate.allowed && autoEditGate.userActionable
      ? autoEditGate
      : null;
  const editOffered = editOffer.offered;
  // The material screen prints this beside the DISABLED toggle. `null` when the
  // Discord gate is the blocker — that one already has its own notice, and two
  // explanations for one dead control is worse than one.
  const editUnavailable = editOffer.offered ? null : editOffer;

  /**
   * ⛳ A GATE THAT CLOSES UNDER A TOGGLE THAT IS ALREADY ON MUST TURN IT OFF.
   *
   * `editOffered` is derived from an async read (the editing gate) and from the
   * plan, either of which can resolve or CHANGE after the creator has flipped
   * the toggle. (Discord is NOT one of its inputs any more — see
   * `autoEditNudge`.) Leaving `autoEdit` true while the
   * control that owns it has disappeared is the worst of both: the material
   * screen is showing, the toggle is not, and the run would be refused.
   *
   * It cannot flap on first paint: `autoEdit` starts false, so this is a no-op
   * until the creator opts in.
   */
  useEffect(() => {
    if (!editOffered && autoEdit) setAutoEdit(false);
  }, [editOffered, autoEdit]);

  // ── Staging ─────────────────────────────────────────────────────────────

  const addFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      // ⛔ SNAPSHOT NOW. `files` is the input's LIVE FileList, not a copy, and the
      // onChange below resets `e.target.value = ""` on the very next line — which
      // in a real browser EMPTIES this exact object (same reference). React does
      // not run the updater passed to setItems inside the handler; it runs it
      // during the render pass, by which time the reset has already happened, so
      // reading `files` in there saw ZERO items and staged nothing. That was the
      // "Nothing staged yet." bug: no error, no failed request, nothing in the
      // server log, because the uploader was never reached.
      //
      // Do NOT "fix" this by moving or deleting the value reset — that reset is
      // what lets a creator re-pick the same file after removing it.
      //
      // jsdom does NOT implement the file-clearing side effect of the `value`
      // setter, so the pre-existing test passed against the broken code. The
      // regression test for this has to fake that side effect or it proves
      // nothing — see `stages every picked file even when the input is reset`.
      const picked = Array.from(files);
      setItems((prev) => {
        const room = MAX_BATCH_ITEMS - prev.length;
        if (room <= 0) return prev;
        const added: StagedItem[] = picked.slice(0, room).map((file) => ({
          ref: nextRef(),
          source: "upload" as const,
          filename: file.name,
          file,
          description: "",
        }));
        if (picked.length > room) {
          toast.warning(
            `A batch holds ${MAX_BATCH_ITEMS} videos. The extras weren't added.`,
          );
        }
        return [...prev, ...added];
      });
    },
    [toast],
  );

  const scanFolder = useCallback(async () => {
    setScanError("");
    setScanning(true);
    try {
      const res = await fetch("/api/videos/from-drive-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderUrl }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        files?: { id: string; name: string }[];
        truncated?: boolean;
        error?: unknown;
      };
      if (!res.ok) {
        setScanError(
          typeof body.error === "string"
            ? body.error
            : "Couldn't read that folder. Make sure it's shared with anyone who has the link.",
        );
        return;
      }
      const found = body.files ?? [];
      if (found.length === 0) {
        setScanError("No videos in that folder.");
        return;
      }
      if (body.truncated) {
        toast.warning("That folder is very large. Only the first pages were read.");
      }
      setItems(
        found.slice(0, MAX_BATCH_ITEMS).map((f) => ({
          ref: nextRef(),
          source: "drive" as const,
          filename: f.name,
          driveFileId: f.id,
          description: "",
        })),
      );
      if (found.length > MAX_BATCH_ITEMS) {
        toast.warning(
          `That folder has ${found.length} videos. The first ${MAX_BATCH_ITEMS} were staged.`,
        );
      }
    } catch {
      setScanError("Network error reading that folder.");
    } finally {
      setScanning(false);
    }
  }, [folderUrl, toast]);

  /** A ref left the batch: its caption and its deal override go with it. */
  const forgetRef = useCallback((ref: string) => {
    setDealByRef((prev) => {
      if (!(ref in prev)) return prev;
      const next = { ...prev };
      delete next[ref];
      return next;
    });
    setDescByRef((prev) => {
      if (!(ref in prev)) return prev;
      const next = { ...prev };
      delete next[ref];
      return next;
    });
  }, []);

  const removeItem = useCallback(
    (ref: string) => {
      setItems((prev) => prev.filter((i) => i.ref !== ref));
      forgetRef(ref);
    },
    [forgetRef],
  );

  const setDescription = useCallback((ref: string, description: string) => {
    setDescByRef((prev) => ({ ...prev, [ref]: description }));
  }, []);

  // ── ⛳ MATERIAL (auto-edit ON) ───────────────────────────────────────────

  /**
   * Upload picked files as EDIT-REQUEST INGREDIENTS, through the shared
   * handshake. No second uploader: `stageIngredientFiles` presigns, PUTs, and
   * keeps only the server-minted key — which is the key the organiser then
   * assigns and the route then verifies.
   *
   * ⚠️ `advisoryTotals: { count: 0, bytes: 0 }` IS THE HONEST VALUE HERE, not a
   * bypass. Those numbers tell the presign route what is already on THIS
   * request; in this flow the request a file will land on has not been built
   * yet, so a batch-wide total would refuse the eleventh upload of a perfectly
   * legal batch spread across four videos. The per-request caps are re-applied
   * over the ACTUAL key list at submit, and the organiser refuses an eleventh
   * file into one video before the creator can get there.
   */
  const pickMaterial = useCallback(
    async (files: FileList) => {
      // ⛔ SNAPSHOT FIRST — the same live-FileList trap `addFiles` documents
      // below: the input's value is reset on the next line and empties this
      // exact object in a real browser.
      const picked = Array.from(files);
      if (picked.length === 0) return;
      setUploadError(null);
      setUploading(true);
      try {
        const { staged, error } = await stageIngredientFiles(picked, material, {
          max: MAX_BATCH_ITEMS,
          maxMessage: `A batch holds ${MAX_BATCH_ITEMS} files. Remove one to add another.`,
          advisoryTotals: { count: 0, bytes: 0 },
          // Render each file the moment it lands, so a long upload is visibly
          // progressing rather than apparently hung.
          onStaged: (sofar) => setMaterial(sofar),
        });
        setMaterial(staged);
        setUploadError(error);
      } finally {
        setUploading(false);
      }
    },
    [material],
  );

  /**
   * Take material back out. The bytes are discarded AT THE MOMENT OF
   * ABANDONMENT (the same DELETE the single-post tray uses) rather than left
   * for the TTL sweep, and the file is dropped from whichever video held it —
   * a group naming a key that no longer exists would fail its own row.
   */
  const removeMaterial = useCallback((storagePath: string) => {
    setMaterial((prev) => prev.filter((m) => m.storagePath !== storagePath));
    setVideos((prev) => dropMaterial(prev, storagePath));
    void discardStagedIngredients([storagePath]);
  }, []);

  const assign = useCallback((storagePath: string, videoId: string | null) => {
    setVideos((prev) => assignMaterial(prev, storagePath, videoId));
  }, []);

  const addVideo = useCallback(() => {
    setVideos((prev) =>
      prev.length >= MAX_MATERIAL_VIDEOS ? prev : [...prev, newMaterialVideo(prev)],
    );
  }, []);

  const removeVideo = useCallback(
    (videoId: string) => {
      setVideos((prev) => removeMaterialVideo(prev, videoId));
      // The video's ref carried a caption and possibly a deal. Its material
      // returns to the pile; those two do not follow it anywhere.
      forgetRef(videoId);
    },
    [forgetRef],
  );

  // ── The schedule ────────────────────────────────────────────────────────
  const times = useMemo(
    () =>
      spreadSchedule({
        startISO: new Date(startAt).toISOString(),
        intervalHours: Number(intervalHours),
        count: rowCount,
      }),
    [startAt, intervalHours, rowCount],
  );

  /**
   * The rows the plan screen lists, from whichever path built them.
   *
   * ONE SHAPE, because everything downstream of here — the schedule column, the
   * caption box, the per-row UGC Deal select — is identical for a staged file
   * and for an organised video. Only the LABEL differs, and it differs because
   * the two things genuinely are different: a filename, or a video and how much
   * material is in it.
   */
  const planRows: readonly StagedItem[] = useMemo(
    () =>
      autoEdit
        ? videos.map((v, i) => ({
            ref: v.id,
            source: "upload" as const,
            filename: `Video ${i + 1} · ${v.materialPaths.length} file${
              v.materialPaths.length === 1 ? "" : "s"
            }`,
            description: "",
          }))
        : items,
    [autoEdit, videos, items],
  );

  // ── The run ─────────────────────────────────────────────────────────────

  const execute = useCallback(
    async (runItems: readonly BatchRunItem[]) => {
      if (runItems.length === 0) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setScreen("results");
      setProgress({});

      // Every attempt of one run carries the SAME id. `start` mints it; this is
      // the belt-and-braces for a call that somehow arrives without one.
      if (!batchRunIdRef.current) batchRunIdRef.current = newBatchRunId();

      const { outcomes: result } = await runBatchPlan({
        items: runItems,
        batchRunId: batchRunIdRef.current,
        campaignId: campaignId || undefined,
        referenceVideoId: referenceUrl.trim() || undefined,
        notes: notes.trim() || undefined,
        deps: {
          uploadVideo: (file, onProgress, signal) =>
            uploadVideoFile(file, { onProgress, signal }),
          isCancelled: isUploadCancelled,
          ...runDeps,
          // B8: keep what the posting partner did with each saved row.
          fetch: tapBoostedSaveNotices(runDeps?.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)), recordNotice),
        },
        onProgress: (p) => setProgress((prev) => ({ ...prev, [p.ref]: p })),
        signal: controller.signal,
      });

      // ⚠️ MERGE BY `ref`, NEVER REPLACE. A retry runs only the failures, so
      // overwriting the list would erase every row that already succeeded and
      // report "3 of 3 planned" for a batch of twenty.
      setOutcomes((prev) => {
        const merged = new Map(prev.map((o) => [o.ref, o]));
        for (const o of result) merged.set(o.ref, o);
        return [...merged.values()];
      });

      // Refetch the planner only when something actually landed. A batch that
      // failed end to end must not make the list flash.
      if (result.some((o) => o.status === "planned")) onPlanned();
      setRunning(false);
      abortRef.current = null;
    },
    [campaignId, notes, onPlanned, recordNotice, referenceUrl, runDeps],
  );

  /**
   * The batch, as the runner wants it — ONE builder for both paths and for both
   * presses (`start` and the scoped `retry`).
   *
   * ⚠️ IT WAS WRITTEN OUT FOUR TIMES BEFORE THIS. Two paths × two presses, and
   * the failure mode of a fifth copy is silent: a retry that forgets
   * `assetPaths` re-plans the row with no material and the server refuses it,
   * on a screen whose whole job is telling the creator what to retry.
   */
  const buildRunItems = useCallback((): readonly BatchRunItem[] => {
    const at = (i: number) => times[i] ?? new Date(startAt).toISOString();
    const deal = (ref: string) =>
      ref in dealByRef ? { campaignId: dealByRef[ref] } : {};

    if (autoEdit) {
      return videos.map((video, i) => ({
        // The organiser's id IS the ref: stable for the life of the batch, so a
        // retry keys onto the same `(userId, batchRunId, ref)` replay identity.
        ref: video.id,
        source: "upload" as const,
        filename: `Video ${i + 1}`,
        description: descByRef[video.id] ?? "",
        scheduledAt: at(i),
        premiumRail: premium,
        autoEdit: true,
        // ⛳ THE GROUPING, ON THE WIRE. This video's material and no other's.
        assetPaths: video.materialPaths,
        ...deal(video.id),
      }));
    }

    // ⛳ `StagedItem.source` IS OPTIONAL, AND THIS PANEL STILL CANNOT HOLD ONE
    // WITHOUT IT. The field went optional so the COMPOSER's tray could hold a
    // row with nothing attached (owner, 2026-08-23: *"for batching flow dont
    // make the person uplaod a videos or a video"* — see StagedItem's own
    // docblock). This panel is the other caller: every item it holds was minted
    // by `addFiles` (`source: "upload"`) or by the Drive scan
    // (`source: "drive"`), and it does not render `onAddEmptyRow`, which is the
    // only control that mints one without a source.
    //
    // So the filter STATES that invariant instead of assuming it — and it is a
    // filter rather than a `?? "upload"` on purpose: defaulting would relabel a
    // Drive item as an upload and send `runPlanItem` looking for a `File` that
    // was never there. Dropping an impossible item is the safe direction; the
    // day cap and the quote both read this same list, so a dropped item is not
    // quoted for either.
    return items
      .filter((it): it is StagedItem & { source: BatchSource } =>
        Boolean(it.source),
      )
      .map((item, i) => ({
      ref: item.ref,
      source: item.source,
      filename: item.filename,
      file: item.file,
      driveFileId: item.driveFileId,
      description: descByRef[item.ref] ?? "",
      scheduledAt: at(i),
      premiumRail: premium,
      // ⛳ OFF MEANS OFF. With the toggle down the bulk flow is the single-post
      // flow repeated: no editor, nothing charged, no reference.
      ...deal(item.ref),
    }));
  }, [autoEdit, dealByRef, descByRef, items, premium, startAt, times, videos]);

  const start = useCallback(() => {
    // Defence in depth. The button is already disabled from the SAME predicate
    // (see PlanScreen), so this is unreachable in one render — it exists for
    // the frame where the gate refetches under a press. It is NOT the
    // authority: `POST /api/posts/batch-plan` re-proves the quote server-side
    // and 402s, which is the check a hand-built request cannot skip.
    // Same defence, same reason, for the mark that actually spends. The route
    // re-proves the whole-batch quote and 402s, which is the check a hand-built
    // request cannot skip.
    if (editBlocked) {
      toast.error(editBlocked.detail);
      return;
    }
    // ⛳ A FRESH RUN. New logical operation id — a creator deliberately planning
    // the same staged files again is asking for new rows and must get them;
    // only a RETRY of this run reuses the id.
    batchRunIdRef.current = newBatchRunId();

    void execute(buildRunItems());
  }, [buildRunItems, editBlocked, execute, toast]);

  const summary = useMemo(() => summarizeBatch(outcomes), [outcomes]);

  const retry = useCallback(() => {
    const failedRefs = new Set(
      outcomes
        .filter((o) => o.status === "failed" && o.code !== "DAY_CAP_REACHED" && o.code !== "CANCELLED")
        .map((o) => o.ref),
    );
    // Built from the SAME builder `start` uses and then filtered, so a retried
    // row cannot differ from the row that was first submitted — including its
    // schedule slot, which is what keeps a re-planned row at its original time.
    void execute(buildRunItems().filter((i) => failedRefs.has(i.ref)));
  }, [buildRunItems, execute, outcomes]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const capLine =
    allowance && allowance.remaining !== null && rowCount > allowance.remaining
      ? `Your plan allows ${allowance.limit} posts a day and ${allowance.remaining} are left. ` +
        `The last ${rowCount - allowance.remaining} won't be planned today.`
      : null;

  /**
   * The crumb counts what the creator is currently handling, against a
   * denominator that actually bounds it. Files while material is being staged
   * and sorted (`/50`, the batch bound); VIDEOS once the batch IS videos —
   * where "2/50" would compare a video count against a file cap and read as
   * "48 more videos allowed", which is off by a factor of five.
   */
  const crumb =
    autoEdit && (screen === "plan" || screen === "results")
      ? `${rowCount} video${rowCount === 1 ? "" : "s"}`
      : `${autoEdit ? material.length : items.length}/${MAX_BATCH_ITEMS}`;

  return (
    <div className="mx-auto w-full max-w-3xl py-4 sm:py-6">
      <div className="mb-5 flex items-center gap-3">
        <button
          type="button"
          onClick={
            screen === "source"
              ? onBack
              : // One step back, not all the way to the start: an organised
                // batch that jumped to screen ① would lose nothing, but the
                // creator would have to walk forward through it again.
                () =>
                  setScreen(
                    screen === "plan" && autoEdit ? "organise" : "source",
                  )
          }
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-control text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <span className="text-micro uppercase text-themed-dim">
          Batch · {crumb}
        </span>
      </div>

      <Card className="p-5 sm:p-6">
        {screen === "source" && (
          <BatchMaterialScreen
            autoEdit={autoEdit}
            onAutoEdit={setAutoEdit}
            editOffered={editOffered}
            editUnavailable={editUnavailable}
            autoEditGate={autoEditNudge}
            material={material}
            onPickMaterial={(files) => void pickMaterial(files)}
            onRemoveMaterial={removeMaterial}
            uploading={uploading}
            uploadError={uploadError}
            source={source}
            onSource={setSource}
            items={items}
            onAddFiles={addFiles}
            onRemoveItem={removeItem}
            folderUrl={folderUrl}
            onFolderUrl={setFolderUrl}
            scanning={scanning}
            scanError={scanError}
            onScan={scanFolder}
            onOpenDriveAutoPost={onOpenDriveAutoPost}
            // ⛳ THE FORK. ON goes to the organiser; OFF goes straight to the
            // plan screen, exactly as it always did.
            onNext={() => setScreen(autoEdit ? "organise" : "plan")}
          />
        )}

        {screen === "organise" && (
          <BatchOrganiseScreen
            material={material}
            videos={videos}
            onAssign={assign}
            onNewVideo={addVideo}
            onRemoveVideo={removeVideo}
            blocked={materialBoardBlockedReason(videos)}
            onBack={() => setScreen("source")}
            onNext={() => setScreen("plan")}
          />
        )}

        {screen === "plan" && (
          <PlanScreen
            campaigns={campaigns}
            campaignId={campaignId}
            onCampaign={setCampaignId}
            dealByRef={dealByRef}
            onRowDeal={(ref, value) =>
              setDealByRef((prev) => {
                const next = { ...prev };
                // `""` is the "No UGC Deal" option and is STORED, as null,
                // because choosing it is an override. Only FOLLOW_BATCH
                // removes the row from the map.
                if (value === FOLLOW_BATCH) delete next[ref];
                else next[ref] = value === "" ? null : value;
                return next;
              })
            }
            startAt={startAt}
            onStartAt={setStartAt}
            intervalHours={intervalHours}
            onIntervalHours={setIntervalHours}
            items={planRows}
            descByRef={descByRef}
            times={times}
            onDescription={setDescription}
            capLine={capLine}
            autoEdit={autoEdit}
            referenceUrl={referenceUrl}
            onReferenceUrl={setReferenceUrl}
            notes={notes}
            onNotes={setNotes}
            editCostNote={editCostNote}
            editCostLabel={
              // A figure rides the button ONLY when something is owed and the
              // balance covers it; never a "Free" suffix (2026-10-23).
              editOffer.offered && editOffer.creditMetered && editOffer.editCount > 0 &&
              editOffer.totalCredits > 0 && editBlocked?.reason !== "MONTHLY_EDIT_LIMIT"
                ? `${editOffer.totalCredits} ${editOffer.totalCredits === 1 ? "credit" : "credits"}`
                : null
            }
            editBlockedDetail={editBlocked?.detail ?? null}
            editBlockedBuyable={editBlocked?.reason === "MONTHLY_EDIT_LIMIT"}
            buyError={buyError}
            onBuyCredits={buyCredits}
            onStart={start}
          />
        )}

        {screen === "results" && (
          <BatchResultsScreen
            items={planRows}
            outcomes={outcomes}
            progress={progress}
            running={running}
            runningTitle="Planning your batch…"
            doneTitle="Batch finished"
            summaryLine={boostedBatchSummaryLine(outcomes.flatMap(o => o.status === "planned" ? [notices[o.ref]] : []), summary.failed, "planned") ?? batchSummaryLine(summary)}
            notices={notices}
            retryable={summary.retryable}
            onRetry={retry}
            onStop={stop}
            onDone={onBack}
          />
        )}
      </Card>
    </div>
  );
}

// ─── ② Plan ─────────────────────────────────────────────────────────────────

function PlanScreen({
  campaigns,
  campaignId,
  onCampaign,
  dealByRef,
  onRowDeal,
  startAt,
  onStartAt,
  intervalHours,
  onIntervalHours,
  items,
  descByRef,
  times,
  onDescription,
  capLine,
  autoEdit,
  referenceUrl,
  onReferenceUrl,
  notes,
  onNotes,
  editCostNote,
  editCostLabel,
  editBlockedDetail,
  editBlockedBuyable,
  buyError,
  onBuyCredits,
  onStart,
}: {
  readonly campaigns: readonly BatchPlanCampaign[];
  readonly campaignId: string;
  readonly onCampaign: (id: string) => void;
  /**
   * ref → the deal that row chose. Absent ⇒ it follows `campaignId`; `null` ⇒
   * the creator explicitly picked "No UGC Deal", which is not the same thing.
   */
  readonly dealByRef: Readonly<Record<string, string | null>>;
  /** `FOLLOW_BATCH` clears the row's override; anything else sets it. */
  readonly onRowDeal: (ref: string, value: string) => void;
  readonly startAt: string;
  readonly onStartAt: (v: string) => void;
  readonly intervalHours: string;
  readonly onIntervalHours: (v: string) => void;
  /** One entry per ROW: a staged file (auto-edit off) or an organised video. */
  readonly items: readonly StagedItem[];
  readonly descByRef: Readonly<Record<string, string>>;
  readonly times: readonly string[];
  readonly onDescription: (ref: string, v: string) => void;
  readonly capLine: string | null;
  /**
   * ⛳ THE TOGGLE'S VALUE, DECIDED TWO SCREENS AGO. It is not settable here —
   * that is the whole 2026-08-12 change. With it ON the reference link and the
   * brief are shown and the link is REQUIRED; with it off there is no editor,
   * so neither control has anywhere to send its value.
   */
  readonly autoEdit: boolean;
  readonly referenceUrl: string;
  readonly onReferenceUrl: (v: string) => void;
  readonly notes: string;
  readonly onNotes: (v: string) => void;
  readonly editCostNote: string | null;
  readonly editCostLabel: string | null;
  readonly editBlockedDetail: string | null;
  readonly editBlockedBuyable: boolean;
  readonly buyError: string | null;
  readonly onBuyCredits: () => void;
  readonly onStart: () => void;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-semibold text-themed">
          When should these go out?
        </h2>
        <p className="mt-1 text-sm text-themed-muted">
          They land in your planner as rows. You pick accounts and publish them
          from there, one at a time or whenever you&apos;re ready.
        </p>
      </div>

      {campaigns.length > 1 && (
        <div>
          {/* A div, not a <label>: a label forwards a click on its text to the
              dropdown's trigger button, which opens the menu from outside it. */}
          <span className="mb-1.5 block text-control text-themed-muted">
            UGC Deal for all of them
          </span>
          <SelectField
            value={campaignId}
            onValueChange={onCampaign}
            aria-label="UGC Deal"
            className={DEAL_TRIGGER}
            options={[NO_DEAL_OPTION, ...campaigns.map(dealOption)]}
          />
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <span className="mb-1.5 block text-control text-themed-muted">
            First one at
          </span>
          <DateTimePicker value={startAt} onChange={onStartAt} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-control text-themed-muted">
            Hours between each
          </span>
          <Input
            type="number"
            min={MIN_BATCH_INTERVAL_HOURS}
            max={MAX_BATCH_INTERVAL_HOURS}
            step={0.25}
            value={intervalHours}
            onChange={(e) => onIntervalHours(e.target.value)}
            aria-label="Hours between each"
          />
        </label>
      </div>

      {capLine && (
        <p
          data-testid="batch-cap-warning"
          className="flex items-start gap-1.5 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-3 py-2 text-control text-themed"
        >
          <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {capLine}
        </p>
      )}

      {/* ⛳ THE EDITOR BRIEF. Shown ONLY with the toggle on, and the toggle was
          set on screen ① — there is no mark to make here any more.

          THE REFERENCE IS REQUIRED, NOT OPTIONAL, ON THIS PATH.
          `EditRequest.referenceVideoId` is NOT NULL by design (Q12.3), so a
          request without one cannot be persisted at all; `evaluateBatchEditAssign`
          returns NO_REFERENCE_VIDEO until it is filled, which is what disables
          the button below AND what the route re-proves server-side. */}
      {autoEdit && (
        <div
          data-testid="batch-edit-block"
          className="space-y-3 rounded-xl border border-themed p-3"
        >
          <div>
            <span className="block text-sm font-medium text-themed">
              What should the editors aim at?
            </span>
            <span className="mt-1 block text-control text-themed-muted">
              Each video is cut from the material you assigned to it and comes
              back onto its planner row.
            </span>
          </div>

          <label className="block">
            <span className="mb-1.5 block text-control text-themed-muted">
              Reference link for all {items.length}: the video you want these
              cut like (required)
            </span>
            <Input
              type="url"
              value={referenceUrl}
              onChange={(e) => onReferenceUrl(e.target.value)}
              placeholder="Paste a TikTok / Instagram / YouTube link"
              aria-label="Reference link for the batch"
              data-testid="batch-edit-reference"
            />
          </label>

          {/* Owner, 2026-08-12: "reference video (REQUIRED) + notes for the
              editor". OPTIONAL — material is the rule, prose is not, and an
              editor with the clips and the reference can already work. */}
          <label className="block">
            <span className="mb-1.5 block text-control text-themed-muted">
              Notes for the editors (optional)
            </span>
            <textarea
              value={notes}
              onChange={(e) => onNotes(e.target.value)}
              rows={3}
              maxLength={MAX_EDITOR_NOTES_LENGTH}
              placeholder="What are you going for? The hook, the pacing, clips to skip…"
              aria-label="Notes for the editors"
              data-testid="batch-edit-notes"
              className="w-full resize-y rounded-xl border border-themed bg-black/5 px-4 py-3 text-sm text-themed placeholder:text-themed-dim transition-all focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] dark:bg-white/5"
            />
          </label>

          {editCostNote && (
            <p
              data-testid="batch-edit-cost"
              className="text-control font-medium text-themed"
            >
              {editCostNote}
            </p>
          )}
          {editBlockedDetail && (
            <p
              data-testid="batch-edit-blocked"
              className="text-control text-[var(--color-danger)]"
            >
              {editBlockedDetail}
            </p>
          )}
          {editBlockedDetail && editBlockedBuyable && (
            <div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={onBuyCredits}
                data-testid="batch-edit-buy-credits"
              >
                Buy top-up credits
              </Button>
              {buyError && (
                <p className="mt-1 text-caption text-[var(--color-danger)]">{buyError}</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* A BORDERED scroll region, not a stack of free-floating cards. The
          first shot of this screen clipped the sixth card's caption input
          halfway through with nothing around it, which reads as a rendering
          fault rather than as "there is more below". One frame + hairline
          dividers make the cut an edge. */}
      <ul className="max-h-72 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
        {items.map((item, i) => (
          <li key={item.ref} className="p-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-control text-themed">
                {item.filename}
              </span>
              <span className="shrink-0 text-mono-data text-themed-dim">
                {formatWhen(times[i])}
              </span>
            </div>
            {/* ⚠️ THE PER-ROW "Send to an editor" CHECKBOX USED TO LIVE HERE.
                It is gone, not moved: with the toggle on EVERY video goes to
                the editors (that is the only reason the organiser assembled
                them), and with it off none do. A per-row opt-out here would
                mean a video with material and no editor — footage nobody will
                ever cut, which is the shape `ComposerAssetsStep` refuses in the
                single-post flow for the same reason. */}
            {/* ⛳ THIS VIDEO'S DEAL. Only when there is a choice to make.
                "X (same as batch)" is a real option and the default one:
                picking it REMOVES the override, which is what keeps the row
                tracking the batch select afterwards. */}
            {campaigns.length > 1 && (
              <SelectField
                value={
                  item.ref in dealByRef
                    ? (dealByRef[item.ref] ?? "")
                    : FOLLOW_BATCH
                }
                onValueChange={(v) => onRowDeal(item.ref, v)}
                aria-label={`UGC Deal for ${item.filename}`}
                data-testid={`batch-row-deal-${item.ref}`}
                className={`mt-2 ${DEAL_TRIGGER}`}
                options={[
                  followBatchOption(campaigns.find((c) => c.id === campaignId)),
                  NO_DEAL_OPTION,
                  ...campaigns.map(dealOption),
                ]}
              />
            )}
            <Input
              value={descByRef[item.ref] ?? ""}
              onChange={(e) => onDescription(item.ref, e.target.value)}
              placeholder="Caption (optional, you can write it later)"
              aria-label={`Caption for ${item.filename}`}
              className="mt-2"
            />
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-end">
        {/* Disabled only when there is nothing to plan or the editor brief
            is incomplete. The server re-proves the batch quote and 402s. */}
        <Button
          onClick={onStart}
          className="h-auto min-h-10 max-w-full whitespace-normal"
          disabled={
            items.length === 0 ||
            editBlockedDetail !== null
          }
          data-batch-run=""
        >
          <Layers className="mr-1.5 h-4 w-4" aria-hidden />
          Plan {items.length} video{items.length === 1 ? "" : "s"}{editCostLabel ? ` · ${editCostLabel}` : ""}
        </Button>
      </div>
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** Short local rendering of a scheduled instant, or an em dash. */
function formatWhen(iso: string | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
