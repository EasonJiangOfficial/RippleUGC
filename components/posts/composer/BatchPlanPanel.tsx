"use client";

/**
 * BatchPlanPanel — stage many finished clips, get many planner rows in ONE
 * press. The face on the core that landed in #1426.
 *
 * ⛳ IT OWNS NO RULE. Every verdict on screen comes from
 * `lib/planner/batch-plan.ts` and every byte of orchestration from
 * `lib/planner/batch-plan-run.ts`. This file is three screens and a state
 * machine; if a number or a sentence here disagrees with the server, that is a
 * bug in this file, because the server evaluates the SAME function fed the SAME
 * shape.
 *
 *   ① source   stage clips — upload, or ONE Drive folder scan
 *   ② review   the spread times, before anything is created
 *   ③ run      per-item progress, then per-item outcomes and a retry
 *
 * ── Ported from V2's `BatchPlanPanel.tsx` (~1,242 lines), WITHOUT ────────────
 *
 *   1. EVERY CREDIT AFFORDANCE. V2 fetched an editing gate, quoted the batch
 *      with `batchEditCostNote`, rendered `data-testid="batch-edit-cost"` and
 *      `batch-edit-blocked`, and disabled its run button on a balance. A
 *      planner row costs nothing here, so those are DELETED rather than blanked
 *      — an element whose only job was showing a price has no job.
 *   2. THE AUTO-EDIT FORK AND THE ORGANISER. V2's screen ① carried an auto-edit
 *      toggle that forked into `BatchOrganiseScreen`, a reference link and an
 *      editor brief. Main already ships that half: it is the Plan path's
 *      existing "Many at once", `batchHandsOff`, and `lib/planner/batch-handoff.ts`.
 *      Re-adding it here would be a second copy of a shipped flow.
 *   3. `GET /api/posts/batch-plan` AND ITS `DayAllowance`. That endpoint does
 *      not exist on main and does not need to: `useSendClipsAccess` already
 *      publishes `remainingPostsToday` to this surface, and the composer
 *      already reads it. A second door to one number is how two numbers happen.
 *   4. THE PER-ROW CAPTION BOX AND THE PER-ROW UGC DEAL SELECT. Fifty rows of
 *      V2's review screen meant fifty controlled `<input>`s plus fifty
 *      `<select>`s, each keystroke re-rendering the list — and a batch-planned
 *      row is a STUB whose caption is written on the row later, which is what
 *      V2's own copy says two lines above the boxes it renders. The batch's one
 *      UGC Deal select stays; `resolveRowDeal` still reads an absent per-row
 *      value as "follow the batch", so nothing about the wire contract changes.
 *
 * ── LEAVING MID-RUN ─────────────────────────────────────────────────────────
 * A 50-clip upload is minutes long, so this is a real question and it has a
 * real answer rather than a hope:
 *   - A genuine NAVIGATION (reload, close, external link) arms `beforeunload`
 *     while the run is in flight, so the browser asks first.
 *   - INSIDE the app nothing unmounts this panel: the run screen replaces the
 *     step in place, and `onPlanned` (which switches to the Planner tab and
 *     takes this screen with it) is called only by Done.
 *   - And if the tab dies anyway, nothing is orphaned in the sense that
 *     matters: phase 2 is ONE atomic request, and `batchRunId` + `ref` is a
 *     `BatchOperation` claim under a unique index, so re-running the same batch
 *     is answered with the rows it already made. The run screen says so.
 *
 * ⚠️ The retired CSS-rotation loader idiom is banned repo-wide, comments
 * included (a guard scans every source file for the literal). The busy state
 * here is `RippleLoader`.
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently. Every
 * translucent fill below is `color-mix(in srgb, …)`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, Layers, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { Input } from "@/components/ui/Input";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { isUploadCancelled, uploadVideoFile } from "@/lib/upload/video-upload";
import {
  BatchSourceScreen,
  nextStagedRef,
  type StagedItem,
} from "@/components/posts/composer/BatchSourceScreen";
import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  MAX_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  batchPlanLabel,
  evaluateBatchPlan,
  newBatchRunId,
  spreadSchedule,
  type BatchOutcome,
  type BatchPlanGate,
  type BatchSource,
} from "@/lib/planner/batch-plan";
import {
  runBatchPlan,
  type BatchRunDeps,
  type BatchRunItem,
  type BatchRunProgress,
} from "@/lib/planner/batch-plan-run";

export interface BatchPlanCampaign {
  readonly id: string;
  readonly name: string;
}

export interface BatchPlanPanelProps {
  readonly campaigns: readonly BatchPlanCampaign[];
  /**
   * The day cap, as `evaluateBatchPlan` wants it.
   *
   * `null` means the plan read is still in flight and the gate FAILS CLOSED —
   * `GATE_UNKNOWN`, "Checking how many you can plan today…". Offering the
   * button now and refusing on press is the enabled-then-403 shape this repo
   * has shipped three times.
   */
  readonly gate: BatchPlanGate | null;
  /** Leave the batch flow, back to the count screen. */
  readonly onBack: () => void;
  /** At least one row landed, so the planner must refetch. */
  readonly onPlanned: () => void;
  /** Opens Accounts, where the watched Drive folder lives. */
  readonly onOpenDriveAutoPost?: () => void;
  /**
   * Transport overrides for the RUN. Production passes nothing and gets the
   * real uploader; tests and the visual harness pass stubs. A seam, because the
   * alternative is a harness that COPIES the panel — and the run screen is
   * precisely the screen a copy must not be trusted for.
   */
  readonly runDeps?: Partial<BatchRunDeps>;
}

type Screen = "source" | "review" | "run";

/** `YYYY-MM-DDTHH:MM` for `<DateTimePicker />`, `minutes` from now. */
function localDatetimeIn(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** Short local rendering of a scheduled instant. Never a raw ISO string. */
export function formatBatchWhen(iso: string | undefined): string {
  if (!iso) return "Not scheduled";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not scheduled";
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function BatchPlanPanel({
  campaigns,
  gate,
  onBack,
  onPlanned,
  onOpenDriveAutoPost,
  runDeps,
}: BatchPlanPanelProps) {
  const toast = useToast();

  const [screen, setScreen] = useState<Screen>("source");
  const [source, setSource] = useState<BatchSource>("upload");
  const [items, setItems] = useState<readonly StagedItem[]>([]);

  const [folderUrl, setFolderUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");

  const [campaignId, setCampaignId] = useState(
    campaigns.length === 1 ? campaigns[0].id : "",
  );
  const [startAt, setStartAt] = useState(() => localDatetimeIn(60));
  const [intervalHours, setIntervalHours] = useState(
    String(DEFAULT_BATCH_INTERVAL_HOURS),
  );

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<string, BatchRunProgress>>({});
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>([]);
  /**
   * What a retry re-runs, as `runBatchPlan` computed it — FULL items with any
   * resolved `videoId` carried forward, so a row whose INSERT failed is retried
   * WITHOUT re-uploading its file. Never rebuilt locally: a second copy of that
   * rule is how a retry re-uploads 50 files nobody needed.
   */
  const [retryItems, setRetryItems] = useState<readonly BatchRunItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  /**
   * ⛳ THE ID THAT MAKES A RETRY SAFE. Minted ONCE per press of "Plan these"
   * and held CONSTANT across every retry of that run, so the route reads
   * `(userId, flow, batchRunId, ref)` as a replay and hands back the row it
   * already created instead of minting a second one.
   *
   * ⚠️ MINTING A FRESH ONE ON RETRY IS THE BUG, NOT THE FIX — it would
   * duplicate every row that actually committed. Pinned by
   * `__tests__/components/BatchPlanPanel.retry-run-id.test.tsx`.
   *
   * A ref, not state: it must not re-render anything, and `retry` must read
   * what `start` minted rather than a value captured in a stale closure.
   */
  const batchRunIdRef = useRef<string>("");

  // ── The whole-batch gate ────────────────────────────────────────────────
  /**
   * Every staged clip resolves to a `Video`, so every one of them charges the
   * day cap — `hasVideo` is true across the board here. A videoless planning
   * row is free (see `BatchPlanItem`), but this flow never makes one.
   */
  const offer = useMemo(
    () =>
      evaluateBatchPlan(
        gate,
        items.map((i) => ({ ref: i.ref, hasVideo: true })),
      ),
    [gate, items],
  );

  /**
   * ⛳ ONE SENTENCE, WITH ASSEMBLY PROBLEMS REPORTED LAST. `evaluateBatchPlan`
   * decides which single reason wins; this renders exactly that and never a
   * list of fifty. An empty tray is NOT a refusal — the creator is mid-flow,
   * and Continue is already disabled on `items.length === 0`.
   */
  const blocked: string | null = !offer.offered
    ? offer.detail
    : (offer.blocked?.detail ?? null);

  // ── Staging ─────────────────────────────────────────────────────────────

  const addFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    // ⛔ SNAPSHOT NOW. `files` is the input's LIVE FileList, and the onChange
    // resets `e.target.value = ""` on the very next line — which in a real
    // browser EMPTIES this exact object. React runs a setState updater during
    // the render pass, by which time the reset has happened, so reading `files`
    // in there stages nothing, with no error and no failed request. jsdom does
    // not implement that side effect, so a test cannot catch it for you.
    const picked = Array.from(files);
    setItems((prev) => [
      ...prev,
      ...picked.map((file) => ({
        ref: nextStagedRef(),
        source: "upload" as const,
        filename: file.name,
        file,
      })),
    ]);
    // ⚠️ DELIBERATELY NOT TRUNCATED AT `MAX_BATCH_ITEMS`. V2 dropped the
    // extras with a toast, which silently discards files the creator picked on
    // purpose and makes `TOO_MANY_ITEMS` unreachable — a rule in the gate that
    // no UI can ever reach is a rule nobody proves. Staging the 51st and
    // refusing the batch as ONE thing ("take out 1") is the same answer, said
    // once, where the fix is.
  }, []);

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
            : "Couldn't read that folder. Make sure it is shared with anyone who has the link.",
        );
        return;
      }
      const found = body.files ?? [];
      if (found.length === 0) {
        setScanError("No videos in that folder.");
        return;
      }
      // ⚠️ THE SCAN IS CAPPED AND A HAND-PICKED UPLOAD IS NOT, and the
      // asymmetry is the point: 51 files a creator chose one by one is a
      // mistake worth naming, while a shared folder holding 300 cuts is not a
      // mistake at all — it is a folder. Refusing the whole scan would leave
      // them nothing to do but empty the folder.
      setItems(
        found.slice(0, MAX_BATCH_ITEMS).map((f) => ({
          ref: nextStagedRef(),
          source: "drive" as const,
          filename: f.name,
          driveFileId: f.id,
        })),
      );
      if (body.truncated) {
        toast.warning(
          "That folder is very large, so only the first pages were read.",
        );
      } else if (found.length > MAX_BATCH_ITEMS) {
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

  const removeItem = useCallback((ref: string) => {
    setItems((prev) => prev.filter((i) => i.ref !== ref));
  }, []);

  // ── The schedule ────────────────────────────────────────────────────────
  /**
   * ⛳ THE PREVIEW IS THE REAL ANSWER, NOT A LOOKALIKE. `spreadSchedule` clamps
   * the interval and guards a malformed start; re-deriving "start + i × gap"
   * here would show a creator times the run then does not use.
   */
  const times = useMemo(
    () =>
      spreadSchedule({
        startISO: new Date(startAt).toISOString(),
        intervalHours: Number(intervalHours),
        count: items.length,
      }),
    [startAt, intervalHours, items.length],
  );

  // ── The run ─────────────────────────────────────────────────────────────

  /**
   * ⚠️ A LONG BATCH CAN OUTLIVE ITS OWN START TIME, and a row scheduled in the
   * past is refused row by row on the way out. The floor is applied where the
   * items are built so the preview and the payload cannot drift.
   */
  const buildRunItems = useCallback(
    (): readonly BatchRunItem[] =>
      // ⛳ `StagedItem.source` became optional so the composer's tray can hold
      // a row with nothing attached (see that type). THIS panel cannot: every
      // item it holds came from a file picker or a Drive scan, and it does not
      // render the "New row" control that would make one. The filter states
      // that rather than assuming it.
      items
        .filter((it): it is StagedItem & { source: BatchSource } =>
          Boolean(it.source),
        )
        .map((item, i) => ({
        ref: item.ref,
        source: item.source,
        file: item.file,
        driveFileId: item.driveFileId,
        filename: item.filename,
        description: "",
        scheduledAt: times[i] ?? new Date(startAt).toISOString(),
      })),
    [items, startAt, times],
  );

  const execute = useCallback(
    async (runItems: readonly BatchRunItem[]) => {
      if (runItems.length === 0) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setScreen("run");

      const { outcomes: result, retryItems: next } = await runBatchPlan({
        items: runItems,
        // Belt and braces: `start` mints it. A run that somehow arrives without
        // one still gets a real identity rather than an empty string the route
        // would 400.
        batchRunId: batchRunIdRef.current || (batchRunIdRef.current = newBatchRunId()),
        campaignId: campaignId || undefined,
        deps: {
          uploadVideo: (file, onProgress, signal) =>
            uploadVideoFile(file, { onProgress, signal }),
          fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
          isCancelled: isUploadCancelled,
          ...runDeps,
        },
        onProgress: (p) => setProgress((prev) => ({ ...prev, [p.ref]: p })),
        onOutcome: (o) =>
          // ⚠️ MERGED BY `ref`, NEVER REPLACED. A retry runs only the failures,
          // so overwriting the list would erase every row that already
          // succeeded and report "3 of 3" for a batch of fifty.
          setOutcomes((prev) => [...prev.filter((p) => p.ref !== o.ref), o]),
        signal: controller.signal,
      });
      setRetryItems(next);
      // Refetch the planner only when something actually landed: a batch that
      // failed end to end must not make the list flash.
      if (result.some((o) => o.status === "planned")) onPlanned();
      setRunning(false);
      abortRef.current = null;
    },
    [campaignId, onPlanned, runDeps],
  );

  const start = useCallback(() => {
    // ⛳ A FRESH RUN GETS A FRESH ID. A creator deliberately planning the same
    // staged files again is asking for new rows and must get them; only a
    // RETRY of this run reuses the id.
    batchRunIdRef.current = newBatchRunId();
    setOutcomes([]);
    setProgress({});
    setRetryItems([]);
    void execute(buildRunItems());
  }, [buildRunItems, execute]);

  const retry = useCallback(() => {
    // ⛳ THE SAME `batchRunId`. `batchRunIdRef` is untouched here on purpose:
    // re-minting it would make every already-committed row a NEW logical
    // operation and plan a second copy of it.
    void execute(retryItems);
  }, [execute, retryItems]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /**
   * A real navigation while the run is in flight asks first. It is the only
   * exit that can actually interrupt phase 1 — see the module docblock for why
   * nothing is orphaned even when someone says yes.
   */
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  // ─── Render ─────────────────────────────────────────────────────────────

  const planned = outcomes.filter((o) => o.status === "planned").length;
  const failed = outcomes.length - planned;

  /**
   * ⛳ ONE MESSAGE, NOT FIFTY COPIES OF ONE MESSAGE.
   *
   * Phase 2 is a single request, so when the server refuses it EVERY item
   * carries the identical sentence — and fifty identical red lines read as
   * fifty problems rather than as the one thing that actually happened. When
   * the failures agree, the sentence is hoisted above the list and each row
   * says only that it failed. When they DISAGREE (a mixed batch: two uploads
   * dropped, one file rate-limited) every row keeps its own, because then the
   * per-row text is the only thing that says which is which.
   */
  const sharedFailure = (() => {
    const messages = new Set(
      outcomes.flatMap((o) => (o.status === "failed" ? [o.message] : [])),
    );
    return failed > 1 && messages.size === 1 ? [...messages][0] : null;
  })();

  return (
    <div className="mx-auto w-full max-w-3xl py-4 sm:py-6">
      <div className="mb-5 flex items-center gap-3">
        <button
          type="button"
          disabled={running}
          onClick={
            screen === "source"
              ? onBack
              : // One screen back, not all the way out: a reviewed batch that
                // jumped to ① would lose nothing, but the creator would have to
                // walk forward through it again.
                () => setScreen(screen === "run" ? "review" : "source")
          }
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-40"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <span className="text-[11px] uppercase tracking-wide text-themed-dim">
          Batch · {items.length}/{MAX_BATCH_ITEMS}
        </span>
      </div>

      <Card className="p-4 sm:p-5">
        {screen === "source" && (
          <BatchSourceScreen
            source={source}
            onSource={setSource}
            items={items}
            onAddFiles={addFiles}
            onRemove={removeItem}
            folderUrl={folderUrl}
            onFolderUrl={setFolderUrl}
            scanning={scanning}
            scanError={scanError}
            onScan={() => void scanFolder()}
            onNext={() => setScreen("review")}
            blocked={blocked}
            onOpenDriveAutoPost={onOpenDriveAutoPost}
          />
        )}

        {screen === "review" && (
          <div className="space-y-4" data-testid="batch-plan-review">
            <div>
              <h2 className="text-[15px] font-medium text-themed">
                When should these go out?
              </h2>
              <p className="mt-0.5 text-[13px] text-themed-muted">
                They land in your planner as rows. You pick the accounts and
                publish them from there, whenever you are ready.
              </p>
            </div>

            {campaigns.length > 0 && (
              <label className="block">
                <span className="mb-1.5 block text-xs text-themed-muted">
                  UGC Deal for all of them
                </span>
                <select
                  value={campaignId}
                  onChange={(e) => setCampaignId(e.target.value)}
                  aria-label="UGC Deal"
                  className="w-full min-h-11 sm:min-h-0 rounded-md border border-[var(--input-border)] bg-[var(--input-bg)] px-2.5 py-1.5 text-[13px] text-themed"
                >
                  <option value="">No UGC Deal</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="mb-1.5 block text-xs text-themed-muted">
                  First one at
                </span>
                <DateTimePicker value={startAt} onChange={setStartAt} />
              </div>
              <label className="block">
                <span className="mb-1.5 block text-xs text-themed-muted">
                  Hours between each
                </span>
                <Input
                  type="number"
                  min={MIN_BATCH_INTERVAL_HOURS}
                  max={MAX_BATCH_INTERVAL_HOURS}
                  step={0.25}
                  value={intervalHours}
                  onChange={(e) => setIntervalHours(e.target.value)}
                  aria-label="Hours between each"
                />
              </label>
            </div>

            {/* ⛳ THE TIMES `spreadSchedule` ACTUALLY RETURNS, before a single
                row exists. Static rows, so fifty of them are one cheap render
                and typing in the interval box above re-renders text, not fifty
                live controls. */}
            <ul
              data-testid="batch-plan-times"
              className="max-h-72 overflow-y-auto rounded-md border border-themed sm:max-h-[26rem]"
            >
              {items.map((item, i) => (
                <li
                  key={item.ref}
                  data-testid={`batch-plan-time-${item.ref}`}
                  className="flex items-baseline gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
                >
                  <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-themed">
                    {item.filename}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-themed-dim">
                    {formatBatchWhen(times[i])}
                  </span>
                </li>
              ))}
            </ul>

            {blocked && (
              <p
                role="status"
                data-testid="batch-plan-review-blocked"
                className="rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-[12px] text-themed"
                style={{
                  backgroundColor:
                    "color-mix(in srgb, var(--color-warning) 10%, transparent)",
                }}
              >
                {blocked}
              </p>
            )}

            <div className="flex items-center justify-end">
              <Button
                type="button"
                onClick={start}
                disabled={items.length === 0 || blocked !== null}
                data-testid="batch-plan-run"
              >
                <Layers className="mr-1.5 h-4 w-4" aria-hidden />
                {batchPlanLabel(items.length)}
              </Button>
            </div>
          </div>
        )}

        {screen === "run" && (
          <div className="space-y-4" data-testid="batch-plan-run-screen">
            <div>
              <h2 className="text-[15px] font-medium text-themed">
                {running ? "Planning your batch" : "Batch finished"}
              </h2>
              <p
                className="mt-0.5 text-[13px] text-themed-muted"
                data-testid="batch-plan-summary"
              >
                {running
                  ? "One at a time, so a big upload does not fight itself. Keep this tab open."
                  : outcomes.length === 0
                    ? "Nothing ran."
                    : failed === 0
                      ? `All ${planned} are in your planner.`
                      : planned === 0
                        ? `None were planned: all ${failed} failed.`
                        : `${planned} of ${outcomes.length} are in your planner, ${failed} did not make it.`}
              </p>
            </div>

            {sharedFailure && (
              <p
                role="status"
                data-testid="batch-plan-shared-failure"
                className="rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] px-3 py-2 text-[12px] text-themed"
                style={{
                  backgroundColor:
                    "color-mix(in srgb, var(--color-danger) 8%, transparent)",
                }}
              >
                {sharedFailure}
              </p>
            )}

            <ul className="max-h-80 overflow-y-auto rounded-md border border-themed sm:max-h-[28rem]">
              {items.map((item) => {
                const outcome = outcomes.find((o) => o.ref === item.ref);
                const p = progress[item.ref];
                const isFailed = outcome?.status === "failed";
                return (
                  <li
                    key={item.ref}
                    data-testid={`batch-plan-result-${item.ref}`}
                    className="border-b border-themed px-2.5 py-2 last:border-b-0"
                  >
                    <div className="flex items-center gap-2">
                      {isFailed ? (
                        <AlertTriangle
                          className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]"
                          aria-hidden
                        />
                      ) : outcome ? (
                        <Check
                          className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
                          aria-hidden
                        />
                      ) : p ? (
                        <RippleLoader
                          variant="inline"
                          hideLabel
                          color="current"
                          label="Working"
                          size={14}
                        />
                      ) : (
                        // ⚠️ A QUEUED ROW GETS A DOT, NOT A LOADER. The run is
                        // sequential, so at N=50 a loader per row would be 49
                        // animations for work that has not started — noise on
                        // screen and 49 running timers behind it. The one item
                        // actually in flight is the only one moving.
                        <span
                          aria-hidden
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-current text-themed-dim opacity-60"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate text-xs text-themed">
                        {item.filename}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-themed-dim">
                        {outcome
                          ? isFailed
                            ? "Failed"
                            : outcome.replayed
                              ? "Already planned"
                              : "Planned"
                          : p?.phase === "planning"
                            ? "Making the row"
                            : p?.pct !== undefined
                              ? `${Math.round(p.pct)}%`
                              : "Waiting"}
                      </span>
                    </div>

                    {!outcome && p?.phase === "sourcing" && p.pct !== undefined && (
                      <div className="mt-2 ml-6 h-1 overflow-hidden rounded-full bg-[var(--surface-hover)]">
                        <div
                          className="h-full rounded-full bg-[var(--color-primary)] transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(0, p.pct))}%`,
                          }}
                        />
                      </div>
                    )}

                    {outcome?.status === "failed" && !sharedFailure && (
                      <p className="mt-1 ml-6 text-xs text-[var(--color-danger)]">
                        {outcome.message}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {running ? (
                <Button type="button" variant="secondary" onClick={stop}>
                  Stop
                </Button>
              ) : (
                <>
                  {retryItems.length > 0 && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={retry}
                      data-testid="batch-plan-retry"
                    >
                      <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden />
                      Try the {retryItems.length} that failed again
                    </Button>
                  )}
                  <Button type="button" variant="primary" onClick={onPlanned}>
                    Done
                  </Button>
                </>
              )}
            </div>

            {!running && retryItems.length > 0 && (
              <p className="text-right text-xs text-themed-dim">
                Retrying is safe. It never makes a second copy of a row that
                already landed.
              </p>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
