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
 * Three screens, matching the composer's "one decision per screen" discipline
 * as closely as a bulk flow can:
 *
 *   ① SOURCE  — where are the videos? Upload, or a Drive folder. Peers.
 *   ② PLAN    — campaign, when they go out, and (optionally) the premium mark
 *               with ONE total quoted before the button.
 *   ③ RESULTS — per-item outcome, and a retry for exactly the failures.
 *
 * ═══ WHAT IT NEVER DOES ═══════════════════════════════════════════════════
 * It never picks accounts and it never publishes. A batch-planned row lands in
 * the planner exactly like a "+ Add" row — the creator opens it, writes the
 * caption, picks the accounts and schedules it there. Adding the platforms step
 * here would rebuild `BatchDriveModal`, and with it the reason nobody used it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  FolderSearch,
  Layers,
  Trash2,
  UploadCloud,
} from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { Input } from "@/components/ui/Input";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { PREMIUM_RAIL_DESCRIPTION } from "@/lib/plan/premium-rail";
import { usePremiumRailGate } from "@/components/posts/composer/use-premium-rail-gate";
import {
  DEFAULT_BATCH_INTERVAL_HOURS,
  MAX_BATCH_INTERVAL_HOURS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_INTERVAL_HOURS,
  batchPremiumCostNote,
  batchPremiumLabel,
  batchSummaryLine,
  evaluateBatchPremium,
  spreadSchedule,
  summarizeBatch,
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

export interface BatchPlanCampaign {
  readonly id: string;
  readonly name: string;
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
   * Transport overrides for the RUN, for the visual harness. Production passes
   * nothing and gets the real uploader.
   *
   * ⚠️ A SEAM, AND IT HAS PRECEDENT — `usePremiumRailGate(enabled, provided)`
   * carries the same escape hatch for the same reason. The alternative is a
   * harness that COPIES this panel, which is what `e2e/visual/README.md` calls
   * the drift risk; the results screen is the one that shows a partial failure,
   * so it is precisely the screen a copy must not be trusted for. The real
   * uploader talks XHR to a presigned S3 URL, which no in-page `fetch` stub can
   * reach.
   */
  readonly runDeps?: Partial<BatchRunDeps>;
}

/** `remaining: null` ⇒ uncapped (ADMIN). NOT zero — see the route's GET. */
interface DayAllowance {
  readonly limit: number | null;
  readonly remaining: number | null;
}

// ─── Local item model ───────────────────────────────────────────────────────

interface StagedItem {
  readonly ref: string;
  readonly source: BatchSource;
  readonly filename: string;
  readonly file?: File;
  readonly driveFileId?: string;
  readonly description: string;
}

type Screen = "source" | "plan" | "results";

let refSeq = 0;
const nextRef = () => `batch-${Date.now().toString(36)}-${(refSeq += 1)}`;

// ─── Component ──────────────────────────────────────────────────────────────

export function BatchPlanPanel({
  campaigns,
  onBack,
  onPlanned,
  allowance: providedAllowance,
  runDeps,
}: BatchPlanPanelProps) {
  const toast = useToast();

  const [screen, setScreen] = useState<Screen>("source");
  const [source, setSource] = useState<BatchSource>("upload");
  const [items, setItems] = useState<readonly StagedItem[]>([]);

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
  const [premium, setPremium] = useState(false);

  // ── Run ─────────────────────────────────────────────────────────────────
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<string, BatchRunProgress>>({});
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>([]);
  const abortRef = useRef<AbortController | null>(null);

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

  // The premium gate is fetched only once the creator reaches the plan screen —
  // the same laziness `NewVideoComposer` applies (most sessions never need it).
  const { gate } = usePremiumRailGate(screen === "plan");
  const premiumCount = premium ? items.length : 0;
  const premiumOffer = useMemo(
    () => evaluateBatchPremium(gate, premiumCount),
    [gate, premiumCount],
  );
  const costNote = batchPremiumCostNote(premiumOffer);
  const premiumBlocked =
    premiumOffer.offered && premiumOffer.blocked !== null ? premiumOffer.blocked : null;

  // ── Staging ─────────────────────────────────────────────────────────────

  const addFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      setItems((prev) => {
        const room = MAX_BATCH_ITEMS - prev.length;
        if (room <= 0) return prev;
        const added: StagedItem[] = [];
        for (const file of Array.from(files).slice(0, room)) {
          added.push({
            ref: nextRef(),
            source: "upload",
            filename: file.name,
            file,
            description: "",
          });
        }
        if (Array.from(files).length > room) {
          toast.warning(
            `A batch holds ${MAX_BATCH_ITEMS} videos — the extras weren't added.`,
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
        toast.warning("That folder is very large — only the first pages were read.");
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
          `That folder has ${found.length} videos — the first ${MAX_BATCH_ITEMS} were staged.`,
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

  const setDescription = useCallback((ref: string, description: string) => {
    setItems((prev) =>
      prev.map((i) => (i.ref === ref ? { ...i, description } : i)),
    );
  }, []);

  // ── The schedule ────────────────────────────────────────────────────────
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

  const execute = useCallback(
    async (runItems: readonly BatchRunItem[]) => {
      if (runItems.length === 0) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setScreen("results");
      setProgress({});

      const { outcomes: result } = await runBatchPlan({
        items: runItems,
        campaignId: campaignId || undefined,
        deps: {
          uploadVideo: (file, onProgress, signal) =>
            uploadVideoFile(file, { onProgress, signal }),
          fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
          isCancelled: isUploadCancelled,
          ...runDeps,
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
    [campaignId, onPlanned, runDeps],
  );

  const start = useCallback(() => {
    // Defence in depth. The button is already disabled from the SAME predicate
    // (see PlanScreen), so this is unreachable in one render — it exists for
    // the frame where the gate refetches under a press. It is NOT the
    // authority: `POST /api/posts/batch-plan` re-proves the quote server-side
    // and 402s, which is the check a hand-built request cannot skip.
    if (premiumBlocked) {
      toast.error(premiumBlocked.detail);
      return;
    }
    void execute(
      items.map((item, i) => ({
        ref: item.ref,
        source: item.source,
        filename: item.filename,
        file: item.file,
        driveFileId: item.driveFileId,
        description: item.description,
        scheduledAt: times[i] ?? new Date(startAt).toISOString(),
        premiumRail: premium,
      })),
    );
  }, [execute, items, premium, premiumBlocked, startAt, times, toast]);

  const summary = useMemo(() => summarizeBatch(outcomes), [outcomes]);

  const retry = useCallback(() => {
    const failedRefs = new Set(
      outcomes
        .filter((o) => o.status === "failed" && o.code !== "DAY_CAP_REACHED" && o.code !== "CANCELLED")
        .map((o) => o.ref),
    );
    const again = items
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => failedRefs.has(item.ref))
      .map(({ item, i }) => ({
        ref: item.ref,
        source: item.source,
        filename: item.filename,
        file: item.file,
        driveFileId: item.driveFileId,
        description: item.description,
        scheduledAt: times[i] ?? new Date(startAt).toISOString(),
        premiumRail: premium,
      }));
    void execute(again);
  }, [execute, items, outcomes, premium, startAt, times]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const capLine =
    allowance && allowance.remaining !== null && items.length > allowance.remaining
      ? `Your plan allows ${allowance.limit} posts a day and ${allowance.remaining} are left. ` +
        `The last ${items.length - allowance.remaining} won't be planned today.`
      : null;

  return (
    <div className="mx-auto w-full max-w-3xl py-4 sm:py-6">
      <div className="mb-5 flex items-center gap-3">
        <button
          type="button"
          onClick={screen === "source" ? onBack : () => setScreen("source")}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-control text-themed-muted transition-colors hover:bg-black/5 hover:text-themed dark:hover:bg-white/5"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <span className="text-micro uppercase text-themed-dim">
          Batch · {items.length}/{MAX_BATCH_ITEMS}
        </span>
      </div>

      <Card className="p-5 sm:p-6">
        {screen === "source" && (
          <SourceScreen
            source={source}
            onSource={setSource}
            items={items}
            onAddFiles={addFiles}
            onRemove={removeItem}
            folderUrl={folderUrl}
            onFolderUrl={setFolderUrl}
            scanning={scanning}
            scanError={scanError}
            onScan={scanFolder}
            onNext={() => setScreen("plan")}
          />
        )}

        {screen === "plan" && (
          <PlanScreen
            campaigns={campaigns}
            campaignId={campaignId}
            onCampaign={setCampaignId}
            startAt={startAt}
            onStartAt={setStartAt}
            intervalHours={intervalHours}
            onIntervalHours={setIntervalHours}
            items={items}
            times={times}
            onDescription={setDescription}
            premium={premium}
            onPremium={setPremium}
            premiumOffered={premiumOffer.offered}
            premiumBlockedDetail={premiumBlocked?.detail ?? null}
            costNote={costNote}
            capLine={capLine}
            onStart={start}
          />
        )}

        {screen === "results" && (
          <ResultsScreen
            items={items}
            outcomes={outcomes}
            progress={progress}
            running={running}
            summaryLine={batchSummaryLine(summary)}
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

// ─── ① Source ───────────────────────────────────────────────────────────────

function SourceScreen({
  source,
  onSource,
  items,
  onAddFiles,
  onRemove,
  folderUrl,
  onFolderUrl,
  scanning,
  scanError,
  onScan,
  onNext,
}: {
  readonly source: BatchSource;
  readonly onSource: (s: BatchSource) => void;
  readonly items: readonly StagedItem[];
  readonly onAddFiles: (f: FileList | null) => void;
  readonly onRemove: (ref: string) => void;
  readonly folderUrl: string;
  readonly onFolderUrl: (v: string) => void;
  readonly scanning: boolean;
  readonly scanError: string;
  readonly onScan: () => void;
  readonly onNext: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-semibold text-themed">
          Where are the videos?
        </h2>
        <p className="mt-1 text-sm text-themed-muted">
          Pick as many as you like — each one becomes its own planner row.
        </p>
      </div>

      {/* ⚠️ TWO PEERS, NOT A FLOW. Upload is first and is selected by default:
          the epic removed Drive as a REQUIREMENT, and a creator with files on
          their laptop must never have to touch Google to batch. */}
      <div
        role="tablist"
        aria-label="Where the videos come from"
        className="inline-flex rounded-xl border border-themed p-0.5"
      >
        {(
          [
            ["upload", "Upload files", UploadCloud],
            ["drive", "Google Drive folder", FolderSearch],
          ] as const
        ).map(([value, label, Icon]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={source === value}
            onClick={() => onSource(value)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-control transition-colors ${
              source === value
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      {source === "upload" ? (
        <div>
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            multiple
            data-testid="batch-file-input"
            className="hidden"
            onChange={(e) => {
              onAddFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-themed px-4 py-8 text-center transition-colors hover:border-[var(--color-primary)]"
          >
            <UploadCloud className="h-6 w-6 text-themed-muted" aria-hidden />
            <span className="text-sm font-medium text-themed">
              Choose videos
            </span>
            <span className="text-control text-themed-dim">
              Up to {MAX_BATCH_ITEMS} at a time. No Google account needed.
            </span>
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              value={folderUrl}
              onChange={(e) => onFolderUrl(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/..."
              aria-label="Google Drive folder link"
            />
            <Button
              variant="secondary"
              onClick={onScan}
              disabled={scanning || !folderUrl.trim()}
              isLoading={scanning}
            >
              Scan
            </Button>
          </div>
          {scanError && (
            <p className="flex items-start gap-1.5 text-control text-[var(--color-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {scanError}
            </p>
          )}
          <p className="text-control text-themed-dim">
            The folder has to be shared with &quot;Anyone with the link&quot;.
          </p>
        </div>
      )}

      {items.length > 0 && (
        <ul className="max-h-64 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
          {items.map((item) => (
            <li key={item.ref} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-control text-themed">
                {item.filename}
              </span>
              <button
                type="button"
                onClick={() => onRemove(item.ref)}
                aria-label={`Remove ${item.filename}`}
                className="rounded-md p-1 text-themed-dim transition-colors hover:text-[var(--color-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between gap-3">
        <span className="text-control text-themed-dim">
          {items.length === 0
            ? "Nothing staged yet."
            : `${items.length} video${items.length === 1 ? "" : "s"} staged.`}
        </span>
        <Button
          onClick={onNext}
          disabled={items.length === 0}
          data-batch-continue=""
        >
          Continue
        </Button>
      </div>
    </div>
  );
}

// ─── ② Plan ─────────────────────────────────────────────────────────────────

function PlanScreen({
  campaigns,
  campaignId,
  onCampaign,
  startAt,
  onStartAt,
  intervalHours,
  onIntervalHours,
  items,
  times,
  onDescription,
  premium,
  onPremium,
  premiumOffered,
  premiumBlockedDetail,
  costNote,
  capLine,
  onStart,
}: {
  readonly campaigns: readonly BatchPlanCampaign[];
  readonly campaignId: string;
  readonly onCampaign: (id: string) => void;
  readonly startAt: string;
  readonly onStartAt: (v: string) => void;
  readonly intervalHours: string;
  readonly onIntervalHours: (v: string) => void;
  readonly items: readonly StagedItem[];
  readonly times: readonly string[];
  readonly onDescription: (ref: string, v: string) => void;
  readonly premium: boolean;
  readonly onPremium: (v: boolean) => void;
  readonly premiumOffered: boolean;
  readonly premiumBlockedDetail: string | null;
  readonly costNote: string | null;
  readonly capLine: string | null;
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
        <label className="block">
          <span className="mb-1.5 block text-control text-themed-muted">
            Campaign
          </span>
          <select
            value={campaignId}
            onChange={(e) => onCampaign(e.target.value)}
            aria-label="Campaign"
            className="w-full rounded-xl border border-themed bg-transparent px-3 py-2 text-sm text-themed"
          >
            <option value="">No campaign</option>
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

      {/* ⛳ THE PREMIUM MARK. Hidden entirely when the rail is not offerable —
          `resolvePublishRouting` would silently downgrade those rows, so a
          control here would take a decision that buys nothing. Exactly the rule
          `PremiumRailControl` states for one post; the only thing that differs
          at N is the NUMBER, which `evaluateBatchPremium` computes against the
          batch and not against one. */}
      {premiumOffered && (
        <div
          data-testid="batch-premium-block"
          className="rounded-xl border border-themed p-3"
        >
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={premium}
              onChange={(e) => onPremium(e.target.checked)}
              data-testid="batch-premium-toggle"
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)]"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-themed">
                {batchPremiumLabel(items.length)}
              </span>
              <span className="mt-1 block text-control text-themed-muted">
                {PREMIUM_RAIL_DESCRIPTION}
              </span>
              {costNote && (
                <span
                  data-testid="batch-premium-cost"
                  className="mt-1.5 block text-control font-medium text-themed"
                >
                  {costNote}
                </span>
              )}
              {premiumBlockedDetail && (
                <span
                  data-testid="batch-premium-blocked"
                  className="mt-1.5 block text-control text-[var(--color-danger)]"
                >
                  {premiumBlockedDetail}
                </span>
              )}
            </span>
          </label>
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
            <Input
              value={item.description}
              onChange={(e) => onDescription(item.ref, e.target.value)}
              placeholder="Caption (optional — you can write it later)"
              aria-label={`Caption for ${item.filename}`}
              className="mt-2"
            />
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-end">
        {/* Disabled while the premium mark is unaffordable, with the reason
            rendered inline above rather than fired as a toast on press — the
            same discipline the composer's Continue uses (`blockedReason`). The
            invariant is still re-checked in `onStart`: a disabled attribute is
            a presentation fact, and the balance can move under it. */}
        <Button
          onClick={onStart}
          disabled={items.length === 0 || premiumBlockedDetail !== null}
          data-batch-run=""
        >
          <Layers className="mr-1.5 h-4 w-4" aria-hidden />
          Plan {items.length} video{items.length === 1 ? "" : "s"}
        </Button>
      </div>
    </div>
  );
}

// ─── ③ Results ──────────────────────────────────────────────────────────────

function ResultsScreen({
  items,
  outcomes,
  progress,
  running,
  summaryLine,
  retryable,
  onRetry,
  onStop,
  onDone,
}: {
  readonly items: readonly StagedItem[];
  readonly outcomes: readonly BatchOutcome[];
  readonly progress: Record<string, BatchRunProgress>;
  readonly running: boolean;
  readonly summaryLine: string;
  readonly retryable: number;
  readonly onRetry: () => void;
  readonly onStop: () => void;
  readonly onDone: () => void;
}) {
  const byRef = new Map(outcomes.map((o) => [o.ref, o]));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-themed">
          {running ? "Planning your batch…" : "Batch finished"}
        </h2>
        <p
          data-testid="batch-summary"
          className="mt-1 text-sm text-themed-muted"
        >
          {running ? `${outcomes.length} of ${items.length} done.` : summaryLine}
        </p>
      </div>

      <ul className="max-h-80 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
        {items.map((item) => {
          const outcome = byRef.get(item.ref);
          const p = progress[item.ref];
          return (
            <li
              key={item.ref}
              data-testid={`batch-row-${item.ref}`}
              className="flex items-start gap-2 px-3 py-2"
            >
              <span className="mt-0.5 shrink-0">
                {outcome?.status === "planned" ? (
                  <Check className="h-3.5 w-3.5 text-[var(--color-success)]" aria-hidden />
                ) : outcome?.status === "failed" ? (
                  <AlertCircle className="h-3.5 w-3.5 text-[var(--color-danger)]" aria-hidden />
                ) : (
                  // The ripple mark is the repo's ONLY loading motif
                  // (__tests__/design/no-animate-spin.test.ts); `hideLabel`
                  // because the filename beside it already says what is
                  // loading.
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    size={14}
                    label={`Working on ${item.filename}`}
                  />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-control text-themed">
                  {item.filename}
                </span>
                {outcome?.status === "failed" && (
                  <span className="mt-0.5 block text-control text-[var(--color-danger)]">
                    {outcome.message}
                  </span>
                )}
                {!outcome && p?.phase === "sourcing" && typeof p.pct === "number" && (
                  <span className="mt-0.5 block text-mono-data text-themed-dim">
                    {Math.round(p.pct)}%
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="flex items-center justify-end gap-2">
        {running ? (
          <Button variant="secondary" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <>
            {/* Offered ONLY for failures a retry could actually fix — a day-cap
                deferral re-fails until midnight, and a button guaranteed to do
                nothing is worse than no button (RETRYABLE_FAILURE_CODES). */}
            {retryable > 0 && (
              <Button
                variant="secondary"
                onClick={onRetry}
                data-testid="batch-retry"
              >
                Retry {retryable} failure{retryable === 1 ? "" : "s"}
              </Button>
            )}
            <Button onClick={onDone}>Done</Button>
          </>
        )}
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
