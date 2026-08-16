/**
 * POST /api/videos/from-drive-batch
 *
 * Download multiple Google Drive videos, upload each to Supabase Storage,
 * create Video records, and schedule posts (with PostTargets).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { uploadBuffer, deleteStorageObject } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { isScheduleCreditsRefusedError } from "@/lib/scheduling/hooks";
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { canCreatePost, requireSoftwareFeatureUser, effectivePlan, EFFECTIVE_PLAN_SELECT, type EffectivePlanUser } from "@/lib/plan";
import { requireLinkedAccountCampaign } from "@/lib/posts/require-linked-account-campaign";
import {
  MANAGED_CREATOR_SELECT,
  type ManagedCreator,
} from "@/lib/va/managed-creator";
import { createManagedUltraPost, isVaGridManaged } from "@/lib/ultra/snap-schedule";
import { checkRateLimit } from "@/lib/rate-limit";
import { isValidYouTubeCategoryId } from "@/lib/youtube/categories";
import { assertCompleteVideoDownload } from "@/lib/posting/video-download-integrity";
import { postNeedsApproval } from "@/lib/approval/gate";
import { notifyApprovalRequest } from "@/lib/messaging";
import { isDriveFileDedupeViolation } from "@/lib/drive/ready-import";
import { assertCreatorScopedCampaign } from "@/lib/campaigns/creator-scope";
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { resolveDriveAutoCaption } from "@/lib/drive/auto-caption";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";

const MAX_SIZE = 500 * 1024 * 1024; // 500 MB

// Server-side bounds for the client-supplied `scheduledAt`. The schema only
// validates it as an ISO datetime, so without these a PAST time clamps delayMs
// to 0 (worker line ~474 then claims the SCHEDULED job and publishes
// immediately, bypassing the user's warm-up window) and a far-future time
// parks a BullMQ delayed job in Redis indefinitely. Mirror the worker slot
// allocator's 5-min publish buffer (lib/drive/schedule-time.ts) and cap the
// horizon so nothing can be parked years out.
const MIN_SCHEDULE_BUFFER_MS = 5 * 60 * 1000; // 5-min publish buffer
const MAX_SCHEDULE_HORIZON_MS = 365 * 24 * 60 * 60 * 1000; // 1 year

const fileSchema = z.object({
  driveFileId: z.string().regex(/^[a-zA-Z0-9_-]{10,80}$/, "Invalid Drive file ID"),
  filename: z.string().min(1),
  // ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX HERE TOO (2026-08-14). Same
  // rule, same message, as every other door. The rail stamp below is the
  // campaign's fulfilment, not this caption.
  description: z.string().max(2200).optional().default("").refine(
    (val) => !val.startsWith("[Tutorial] "),
    { message: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  hashtags: z.string().max(2200).optional(),
  scheduledAt: z.string().datetime(),
  campaignId: z.string().min(1),
  accountIds: z.array(z.string()).min(1, "Select at least one account"),
  // Per-account YouTube settings keyed by connectedAccountId. Required when
  // any accountId belongs to a YOUTUBE platform account.
  youtubeSettings: z
    .record(
      z.string(),
      z.object({
        title: z.string().trim().min(1).max(100),
        privacy: z.enum(["public", "unlisted", "private"]),
        // Reject unknown videoCategory ids up front — same validator as
        // POST /api/posts — so a crafted request can't schedule a post that
        // only fails later inside the worker / YouTube Data API call.
        categoryId: z
          .string()
          .min(1)
          .refine(isValidYouTubeCategoryId, "Unknown YouTube category"),
        madeForKids: z.boolean(),
      }),
    )
    .optional(),
  // Per-account TikTok settings keyed by connectedAccountId. Required when
  // any accountId belongs to a TIKTOK platform account.
  tiktokSettings: z
    .record(
      z.string(),
      z.object({
        privacyLevel: z.enum([
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "FOLLOWER_OF_CREATOR",
          "SELF_ONLY",
        ]),
        allowComment: z.boolean(),
        allowDuet: z.boolean(),
        allowStitch: z.boolean(),
        isBrandOrganic: z.boolean(),
        isBrandedContent: z.boolean(),
      }),
    )
    .optional(),
});

const schema = z.object({
  files: z.array(fileSchema).min(1).max(50),
});

interface BatchResult {
  readonly filename: string;
  readonly videoId: string;
  readonly postId: string;
  readonly status: "success" | "error";
  readonly error?: string;
}

const EXT_MAP: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-msvideo": "avi",
};

/**
 * Download a file from Google Drive by file ID.
 * Uses the direct download URL pattern for publicly shared files.
 */
async function downloadFromDrive(
  fileId: string,
): Promise<{ buffer: Buffer; contentType: string; expectedBytes: number | null }> {
  const downloadUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
  const res = await fetch(downloadUrl, { redirect: "follow" });

  if (!res.ok) {
    throw new Error(`Google Drive returned ${res.status}. Make sure the file is publicly accessible.`);
  }

  const contentType = res.headers.get("content-type") ?? "video/mp4";
  // Bytes the source said it would send — used downstream by
  // assertCompleteVideoDownload to detect a truncated/interrupted transfer.
  // null when the header is missing or unparseable (truncation check skipped).
  const contentLength = res.headers.get("content-length");
  const parsedLength = contentLength != null ? Number.parseInt(contentLength, 10) : NaN;
  const expectedBytes = Number.isFinite(parsedLength) ? parsedLength : null;

  const buffer = Buffer.from(await res.arrayBuffer());

  if (buffer.length === 0) {
    throw new Error("Downloaded file is empty. Check that the Drive link is correct and publicly shared.");
  }

  if (buffer.length > MAX_SIZE) {
    throw new Error("File exceeds 500 MB limit.");
  }

  return { buffer, contentType, expectedBytes };
}

export async function POST(req: NextRequest) {
  // Google Drive BATCH import is a Pro feature (Free ❌ per docs/maps/plan-gating.md).
  // The UI greys out the Drive section for Free users, but that's cosmetic —
  // this server gate is the real enforcement so a Free user can't POST here
  // directly and bypass the paywall. requireSoftwareFeatureUser allows PRO|MAX|ADMIN|trial.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  // Anti-abuse only — NOT a content cap. The real per-video ceiling is the
  // plan's posts/day limit (incrementPostUsage below). 5 batches/hour was far
  // too tight: a creator scheduling several Drive batches in a session (each a
  // single POST of many files) tripped it and saw every selected video error
  // out. 30/hour leaves ample headroom for legitimate batch scheduling while
  // still stopping a runaway script.
  const rl = await checkRateLimit(`drive-batch:${userId}`, { maxRequests: 30, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Batch upload rate limit reached. Try again later." }, { status: 429 });
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
  // lib/posts/require-linked-account-campaign.ts. Whole-batch, unconditional,
  // and BEFORE the per-file loop: a Drive import creates real ScheduledPost
  // rows with real PostTargets, so it is a creation path like any other, and
  // there is no idempotent-replay concern here to defer past (unlike the
  // draft/batch-plan routes) — every file in this batch is a fresh import.
  // AFTER schema validation (same tier as the other creation routes' body
  // checks) so a malformed request 400s without touching the database.
  const linkedAccountRefusal = await requireLinkedAccountCampaign(userId!);
  if (linkedAccountRefusal) return linkedAccountRefusal;

  const { files } = parsed.data;
  const results: BatchResult[] = [];

  // Inc 5b: load the creator ONCE — the effective plan drives limit checks and
  // roster membership gates the VA-grid snap per file. An unrostered creator
  // keeps the raw client time byte-for-byte.
  const planUser = await prisma.user.findUnique({
    where: { id: userId! },
    // Both the effective PLAN (credit/limit checks) and roster MEMBERSHIP (the
    // VA-grid snap) are read off this row — two different questions since spec
    // Q17; see lib/va/managed-creator.ts.
    select: { ...EFFECTIVE_PLAN_SELECT, ...MANAGED_CREATOR_SELECT } as const,
  });

  /**
   * ⛳ THE ROUTING DECISION, RESOLVED ONCE FOR THIS REQUEST — see the identical
   * `requestEffectivePlan` in `POST /api/posts` for the three-way split this
   * closes. Threaded into BOTH the creation charge and the enqueue intent so
   * the debit, the destination and the compensating refund cannot disagree
   * about which plan this import was billed on.
   *
   * A batch import runs the loop below many times; resolving here rather than
   * per file also means every row in one request is routed on ONE answer,
   * instead of file 1 and file 20 landing on different rails because a trial
   * lapsed between them.
   */
  const requestEffectivePlan = planUser ? effectivePlan(planUser) : null;

  // `fileIndex` only exists to give each imported row a DISTINCT sortOrder
  // (see buildData below) — one batch should not stack every row on one value.
  for (const [fileIndex, file] of files.entries()) {
    // Tracks the Supabase object once uploaded, so we can delete it if a later
    // step (Video/ScheduledPost create) throws — otherwise it orphans forever.
    let uploadedPath: string | null = null;
    // Flips true the instant the durable rows (Video + ScheduledPost) are both
    // committed. Past that point a later failure (enqueue/reminder)
    // must NEVER delete the uploaded media: the post points at it and the
    // (userId, driveFileId) dedupe marker survives, so deleting would strand a
    // live post on missing media AND make the file un-re-importable (E1).
    let persisted = false;
    /**
     * The Video row id, once committed — hoisted out of the try because the
     * catch below has to be able to undo it. A credit refusal (Q6) rolls back
     * the ScheduledPost but NOT this row, which was created earlier and outside
     * that transaction; leaving it would keep the `(userId, driveFileId)`
     * dedupe marker in place and make the file un-re-importable after a top-up.
     */
    let createdVideoId: string | null = null;
    try {
      // Bound the client-supplied schedule time server-side. A far-future time
      // parks a BullMQ delayed job in Redis indefinitely, so cap the horizon for
      // ALL files (managed or not — a managed row's snapped slot also derives
      // from this anchor). The too-SOON (5-min buffer) FLOOR is applied later
      // (after managed detection), gated on !managed: a VA-grid-managed file is
      // snapped forward by createManagedUltraPost, so a soon client time is
      // pushed to the next qualifying slot rather than rejected (E2, mirrors #719).
      const scheduledMs = new Date(file.scheduledAt).getTime();
      const nowMs = Date.now();
      if (scheduledMs - nowMs > MAX_SCHEDULE_HORIZON_MS) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "Schedule time is too far in the future (max 1 year out).",
        });
        continue;
      }

      // Check plan limits for each post
      const planCheck = await canCreatePost(userId!);
      if (!planCheck.allowed) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: planCheck.reason,
        });
        continue;
      }

      // Verify all account IDs belong to the user. Exclude disconnected
      // accounts (disconnectedAt != null) so a stale/revoked account can't
      // receive a PostTarget — mirrors the guard in app/api/posts/route.ts.
      const accounts = await prisma.connectedAccount.findMany({
        where: { id: { in: file.accountIds }, userId: userId!, disconnectedAt: null },
      });


      // TikTok compliance: every TIKTOK account must have per-post settings
      // (privacy + interaction flags) supplied in tiktokSettings.
      const tiktokAccounts = accounts.filter((a) => a.platform === "TIKTOK");
      const tiktokSettingsMap = file.tiktokSettings ?? {};
      let tiktokInvalid = false;
      for (const a of tiktokAccounts) {
        const s = tiktokSettingsMap[a.id];
        if (!s) {
          results.push({
            filename: file.filename,
            videoId: "",
            postId: "",
            status: "error",
            error: `TikTok account @${a.username} requires privacy + interaction settings. Provide them in the tiktokSettings field.`,
          });
          tiktokInvalid = true;
          break;
        }
        // CSG Point 3: branded content cannot use the private (Only Me)
        // privacy level. Mirror the guard in app/api/posts/route.ts so a
        // crafted batch request can't bypass it.
        if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
          results.push({
            filename: file.filename,
            videoId: "",
            postId: "",
            status: "error",
            error: `TikTok @${a.username}: branded content cannot use the private (Only Me) privacy level.`,
          });
          tiktokInvalid = true;
          break;
        }
      }
      // If any TikTok account is missing/invalid settings, the loop above
      // pushed an error — skip to the next file.
      if (tiktokInvalid) continue;

      // YouTube compliance: every YOUTUBE account must have per-post settings
      // (title + privacy + category + made-for-kids) supplied in youtubeSettings.
      const youtubeAccounts = accounts.filter((a) => a.platform === "YOUTUBE");
      const youtubeSettingsMap = file.youtubeSettings ?? {};
      for (const a of youtubeAccounts) {
        if (!youtubeSettingsMap[a.id]) {
          results.push({
            filename: file.filename,
            videoId: "",
            postId: "",
            status: "error",
            error: `YouTube account ${a.username} requires a title, visibility, category, and a made-for-kids choice. Provide them in the youtubeSettings field.`,
          });
          break;
        }
      }
      if (youtubeAccounts.some((a) => !youtubeSettingsMap[a.id])) continue;

      if (accounts.length !== file.accountIds.length) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "One or more selected accounts not found.",
        });
        continue;
      }

      // Verify campaign belongs to user AND is not archived. Archived
      // campaigns are read-only — a Drive batch import can't post into one.
      // Select brand fields + approval config so the Auto Feedback gate can
      // run (brand.orgType REQUIRED — the gate fails closed without it, see
      // lib/approval/gate.ts).
      const campaign = await prisma.campaign.findFirst({
        where: { id: file.campaignId, userId: userId!, archivedAt: null },
        select: {
          id: true,
          // userId is loaded so the org-root guard below can compare it to
          // brandId (dual-account F1). Not exposed on the wire.
          userId: true,
          brandId: true,
          name: true,
          requireApproval: true,
          approvalMode: true,
          // ⛳ THE RAIL IS THE CAMPAIGN. Freeze and delete-refund key off
          // ScheduledPost.premiumRail, so this import must stamp it here.
          fulfilment: true,
          brand: { select: { orgType: true } },
          driveWatchFolder: {
            select: { captionMode: true, customCaption: true },
          },
        },
      });
      if (!campaign) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "Campaign not found or is archived.",
        });
        continue;
      }

      // Dual-account F1 (task #75 D5): a Drive BATCH import must never mint into
      // a brand org's ROOT program campaign (userId === brandId) — once
      // published it would create a pay-cycle entry with creatorId === brandId
      // (the org paying its own owner). The `userId: userId!` filter above still
      // matches that row for an isCreatorEnabled brand owner, so this is the
      // uniform write-path guard. Surface the SAME neutral per-file error as the
      // not-found/archived branch (no enumeration oracle). Mirrors POST /api/posts.
      try {
        assertCreatorScopedCampaign(campaign);
      } catch {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "Campaign not found or is archived.",
        });
        continue;
      }

      // Inc 5b/9 — VAs never choose posting times. A ROSTERED creator's row is
      // SNAPPED to the VA grid inside an advisory-locked create tx below, so two
      // concurrent Drive imports for the same VA can't land on the same slot. The
      // Drive download/upload runs BEFORE that lock (never hold the lock across
      // network I/O). An unrostered creator's files keep the raw time.
      const managed = isVaGridManaged(planUser as ManagedCreator | null, campaign);

      // Too-SOON floor — NON-managed (client-time) path ONLY. PR #719 gated this
      // on the manual create path (app/api/posts/route.ts); the batch path never
      // got it. A managed file's time is assigned by the VA-grid snap below
      // (onBrandApproval already guarantees slot − now ≥ 5-min buffer + the grid's pre-slot
      // lead), so a soon client time is snapped forward, never rejected. A
      // non-managed file at now+1min still gets the buffer error, exactly as before.
      // (scheduledMs/nowMs captured above with the horizon cap — reuse them.)
      if (!managed && scheduledMs - nowMs < MIN_SCHEDULE_BUFFER_MS) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "Schedule time must be at least 5 minutes in the future.",
        });
        continue;
      }

      const requestedAt = new Date(file.scheduledAt);

      // Download from Google Drive
      const { buffer, contentType, expectedBytes } = await downloadFromDrive(file.driveFileId);

      // Download-integrity gate (mirrors app/api/videos/from-drive/route.ts):
      // reject a truncated transfer or a non-video body — most importantly
      // Google's large-file "can't scan for viruses" HTML interstitial that the
      // public uc?export=download URL returns with a 200. Without this, that
      // HTML page would be uploaded to storage, a Video + ScheduledPost + publish
      // job + reminder would be created, and the plan cap consumed — only failing
      // much later at publish with a cryptic ffprobe "moov atom not found" error.
      // assertCompleteVideoDownload throws on an HTML/JSON head, an empty buffer,
      // or a byte count short of expectedBytes; the surrounding try/catch turns
      // that into a per-file error result and skips all the create steps below.
      assertCompleteVideoDownload(buffer, {
        expectedBytes,
        filename: file.filename,
      });

      const ext = EXT_MAP[contentType] ?? "mp4";
      const videoId = createId();
      const storagePath = `${userId!}/${videoId}.${ext}`;
      const mimeType = contentType.startsWith("video/") ? contentType : "video/mp4";

      // Upload to Supabase Storage
      await uploadBuffer(storagePath, buffer, mimeType);
      uploadedPath = storagePath;

      // Create Video record. Persist driveFileId so the auto-watch worker's
      // dedup recognizes batch-imported files and never re-imports them as
      // duplicates (the watcher lists the whole folder and skips known IDs).
      // The @@unique([userId, driveFileId]) index (Inc 8) turns a re-import
      // race (double-submit, or this route racing the drive-watch poll) into
      // a P2002 → surface a clear per-file "already imported" error; the
      // outer catch frees the duplicate upload.
      try {
        await prisma.video.create({
          data: {
            id: videoId,
            userId: userId!,
            filename: file.filename,
            storagePath,
            sizeBytes: BigInt(buffer.length),
            mimeType,
            driveFileId: file.driveFileId,
          },
        });
        createdVideoId = videoId;
      } catch (err) {
        // ONLY the (userId, driveFileId) dedupe unique means already-imported.
        // A storagePath P2002 (also @unique on Video) must surface as its own
        // error, never masked as "already imported" (Inc 8 fix).
        if (isDriveFileDedupeViolation(err)) {
          throw new Error(
            `"${file.filename}" was already imported from Google Drive.`,
          );
        }
        throw err;
      }

      // Auto Feedback: hold the post at PENDING_APPROVAL when the brand has
      // force-enabled approval on this brand-managed campaign; else SCHEDULED.
      // Brand-managed ONLY (own/community campaigns never held — fail-closed).
      const needsApproval = postNeedsApproval(campaign);
      const initialStatus = needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

      const buildData = (
        scheduledAt: Date,
      ): Prisma.ScheduledPostUncheckedCreateInput => ({
          userId: userId!,
          videoId,
          description:
            (file.description ?? "").trim() ||
            resolveDriveAutoCaption({
              mode: campaign.driveWatchFolder?.captionMode,
              customCaption: campaign.driveWatchFolder?.customCaption,
              fileName: file.filename,
            }).caption,
          scheduledAt,
          status: initialStatus,
          // Explicit sortOrder so a Drive import never inherits the
          // `@default(0)` "needs backfill" sentinel. sortOrder is the planner's
          // PRIMARY sort key (`sortOrder DESC`), so a 0 row sorts below every
          // row written by any other path (which all use Date.now()-scale or
          // INITIAL_TOP values) — a video imported this second rendered at the
          // very bottom of its column, under months-old work. Production
          // 2026-08-02: 815 rows at the sentinel, 767 of them Drive-imported.
          // Mirrors app/api/posts/route.ts and lib/posts/ensure-daily-rows.ts.
          sortOrder: INITIAL_TOP_SORT_ORDER + fileIndex,
          ...(file.hashtags ? { hashtags: file.hashtags } : {}),
          campaignId: file.campaignId,
          // ⛳ STAMP THE RAIL FROM THE CAMPAIGN (worker new-row shape).
          // This route used to leave the column at the false default, so a
          // boosted import skipped the 3-hour freeze and delete refund.
          premiumRail: campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
          // Inc 9: a VA-grid-managed import occupies a VA slot → flag it so the
          // narrowed partial slot-unique index constrains it. Non-managed Drive
          // imports keep the raw time and stay unflagged (free to collide).
          ...(managed ? { vaGridManaged: true } : {}),
          targets: {
            create: accounts.map((a) => {
              const tiktok =
                a.platform === "TIKTOK" ? tiktokSettingsMap[a.id] : null;
              const youtube =
                a.platform === "YOUTUBE" ? youtubeSettingsMap[a.id] : null;
              return {
                connectedAccountId: a.id,
                status: initialStatus,
                ...(tiktok
                  ? {
                      tiktokPrivacyLevel: tiktok.privacyLevel,
                      tiktokAllowComment: tiktok.allowComment,
                      tiktokAllowDuet: tiktok.allowDuet,
                      tiktokAllowStitch: tiktok.allowStitch,
                      tiktokIsBrandOrganic: tiktok.isBrandOrganic,
                      tiktokIsBrandedContent: tiktok.isBrandedContent,
                    }
                  : {}),
                ...(youtube
                  ? {
                      youtubeTitle: youtube.title,
                      youtubePrivacy: youtube.privacy,
                      youtubeCategoryId: youtube.categoryId,
                      youtubeMadeForKids: youtube.madeForKids,
                    }
                  : {}),
              };
            }),
          },
      });
      // Row creation goes through the shared scheduling layer
      // (lib/scheduling/create.ts) — same payload, same client, same result
      // shape as the inlined create it replaces.
      //
      // On the managed path this runs INSIDE createManagedUltraPost's
      // advisory-locked snap transaction.
      //
      // ⚠️ `db` IS PASSED AS `intent.tx`. This import screen is a deliberate
      // user action that lands a real video on a real schedule, so it pays the
      // same 1 credit as `POST /api/posts` (owner spec Q1) — charging one and
      // not the other would make "import from Drive" a free posting rail. The
      // handle is what lets lib/scheduling/hooks.ts debit inside the insert's
      // transaction, so a refusal leaves no post behind.
      const createScheduledPost = (
        db: typeof prisma | Prisma.TransactionClient,
        scheduledAt: Date,
      ) =>
        createScheduledPostRow(
          {
            origin: "DRIVE_BATCH_IMPORT",
            userId: userId!,
            campaignId: file.campaignId,
            hasVideo: true,
            hasTargets: accounts.length > 0,
            willPublish: !needsApproval,
            premiumRail: campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
            campaignBoosted: campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
            tx: db,
            plan: requestEffectivePlan,
          },
          () => db.scheduledPost.create({ data: buildData(scheduledAt) }),
        );

      // VA-managed rows: snap + create as ONE advisory-locked unit (Inc 9). The
      // Drive download/upload already ran above, so the lock covers only the fast
      // snap+insert. A genuinely exhausted grid → per-file error; undo the Video
      // we just created (row + storage) so the SAME Drive file can be re-imported
      // later (the (userId, driveFileId) unique would otherwise block a retry).
      let post: Awaited<ReturnType<typeof createScheduledPost>>;
      let scheduledDate = requestedAt;
      if (managed) {
        const result = await createManagedUltraPost({
          campaignId: campaign.id,
          creatorUserId: userId!,
          requestedAt,
          createPost: (tx, slot) => createScheduledPost(tx, slot),
        });
        if ("conflict" in result) {
          await prisma.video.delete({ where: { id: videoId } }).catch(() => {});
          if (uploadedPath) {
            await deleteStorageObject(uploadedPath).catch((e) =>
              console.warn(
                `[from-drive-batch] Failed to delete orphaned storage object ${uploadedPath}:`,
                e,
              ),
            );
            uploadedPath = null;
          }
          results.push({
            filename: file.filename,
            videoId: "",
            postId: "",
            status: "error",
            error: "No available VA posting slot for this campaign: capacity/backlog.",
          });
          continue;
        }
        if ("paused" in result) {
          // The campaign is paused (dailyVideos = 0) — it's dropped from the VA
          // roster, so there is NO grid to snap onto. Never persist the raw
          // client time (E3) and never mint an admin capacity alert. Undo the
          // just-uploaded Video (row + storage) exactly like the conflict path so
          // the SAME Drive file re-imports cleanly once the campaign is resumed.
          await prisma.video.delete({ where: { id: videoId } }).catch(() => {});
          if (uploadedPath) {
            await deleteStorageObject(uploadedPath).catch((e) =>
              console.warn(
                `[from-drive-batch] Failed to delete orphaned storage object ${uploadedPath}:`,
                e,
              ),
            );
            uploadedPath = null;
          }
          results.push({
            filename: file.filename,
            videoId: "",
            postId: "",
            status: "error",
            error: "Campaign is paused. Resume it to schedule this post.",
          });
          continue;
        }
        post = result.post;
        scheduledDate = result.slot;
      } else {
        // Wrapped in a transaction ONLY so the credit debit has one to join —
        // see the identical note in app/api/posts/route.ts. The insert is a
        // single statement with a nested `targets.create` and was already
        // atomic on its own; what this adds is the `tx` handle the charge
        // needs in order to commit with the row.
        post = await prisma.$transaction(
          (tx) => createScheduledPost(tx, requestedAt),
          CREDIT_TX_OPTIONS,
        );
      }

      // Durable rows (Video + ScheduledPost) are now BOTH committed. From here on
      // a failure must NOT delete the uploaded media (E1) — the catch below checks
      // this flag before cleaning up storage.
      persisted = true;

      // ATTACH PATH 3 of 7 — Google Drive BATCH import. This is a Drive path
      // that runs on VERCEL, not the worker: hooking only the worker's Drive
      // poller would silently miss every video imported through the app's own
      // "import from Drive" screen. Placed immediately after `persisted = true`
      // so it runs on the same committed row every downstream step assumes, and
      // before the per-file `results.push` so a mint failure cannot change what
      // the caller is told about the import itself.
      await syncReviewLinkForPostSafe(post.id);

      // ⚠️ NO TRIAL-POST INCREMENT HERE (2026-08-13). `incrementPostUsage(userId!)`
      // used to sit on this line. The trial budget is now a COUNT of posts that
      // ACTUALLY PUBLISHED (lib/trial-posts.ts) — creating a post spends nothing,
      // because a post created here may never go out. `canCreatePost` above is what
      // refuses the sixth.

      if (needsApproval) {
        // Held post: do NOT enqueue a publish job (approve mints it later).
        // Notify the brand for DISCORD/SLACK modes (per-creator channel — R1);
        // ON_SITE surfaces in the on-site queue. notify never throws.
        if (campaign.approvalMode === "DISCORD" || campaign.approvalMode === "SLACK") {
          notifyApprovalRequest({
            id: post.id,
            userId: post.userId,
            description: post.description,
            scheduledAt: post.scheduledAt,
            videoId: post.videoId,
            status: post.status,
            campaign: { id: campaign.id, name: campaign.name },
            user: null,
          }).catch((err) => {
            console.error("[from-drive-batch] notifyApprovalRequest failed (post still held):", err);
          });
        }
      } else {
        // Shared scheduling layer (lib/scheduling/enqueue.ts) — mints the
        // versioned publishJobId, persists it, and enqueues the delayed
        // `publish-post` job.
        await enqueueScheduledPublish({
          postId: post.id,
          scheduledAt: scheduledDate,
          intent: {
            origin: "DRIVE_BATCH_IMPORT",
            userId: userId!,
            campaignId: file.campaignId,
            hasVideo: true,
            hasTargets: accounts.length > 0,
            willPublish: true,
            // ⛳ THE SAME DECISION THE CREATION CHARGE WAS POSTED AGAINST —
            // previously omitted, which let the promotion seam and the
            // destination each reload it. See `requestEffectivePlan`.
            plan: requestEffectivePlan,
            premiumRail: campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
            campaignBoosted: campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED,
          },
          // TOMBSTONE (2026-08-08): the Next.js-coupled `afterEnqueue` tail
          // used to schedule the VA warmup reminders and mint the PRE/POST
          // `VaWarmupTask` rows for a VA-grid-managed NON-approval import
          // (Inc 9 S.gap0). Both went with the in-app warmup product.
        });
      }

      results.push({
        filename: file.filename,
        videoId,
        postId: post.id,
        status: "success",
      });
    } catch (err) {
      // ── OWNER SPEC Q6: an insufficient balance BLOCKS this file, honestly. ──
      // Handled ahead of the generic branch because it is not an error at all —
      // it is the metering system working. The post never existed (the debit
      // and the insert shared a transaction and both unwound), so this mirrors
      // the `conflict` / `paused` cleanup exactly: undo the Video row and its
      // storage object so the SAME Drive file re-imports cleanly once the user
      // tops up. Without the Video delete, the `(userId, driveFileId)` unique
      // marker would block that retry forever.
      //
      // Every other file in the batch keeps processing: a batch of 10 with 3
      // credits left must import 3 and say precisely why the other 7 did not.
      if (isScheduleCreditsRefusedError(err)) {
        if (createdVideoId) {
          await prisma.video.delete({ where: { id: createdVideoId } }).catch(() => {});
        }
        if (uploadedPath) {
          await deleteStorageObject(uploadedPath).catch((e) =>
            console.warn(
              `[from-drive-batch] Failed to delete orphaned storage object ${uploadedPath}:`,
              e,
            ),
          );
          uploadedPath = null;
        }
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: err.message,
        });
        continue;
      }
      console.error(`[from-drive-batch] Error processing ${file.filename}:`, err);
      // Clean up the uploaded object ONLY when no durable rows were committed
      // (E1). Once `persisted` is true the Video + ScheduledPost exist and point
      // at this object: a post-commit failure (enqueue/reminder) must
      // leave the media intact so the recoverable post isn't stranded and the
      // (userId, driveFileId) dedupe marker keeps matching real media. A pre-commit
      // failure still frees the orphan exactly as before.
      if (uploadedPath && !persisted) {
        await deleteStorageObject(uploadedPath).catch((e) =>
          console.warn(`[from-drive-batch] Failed to delete orphaned storage object ${uploadedPath}:`, e)
        );
      }
      results.push({
        filename: file.filename,
        videoId: "",
        postId: "",
        status: "error",
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  return NextResponse.json({ results });
}
