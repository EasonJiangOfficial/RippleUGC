/**
 * Shared server projection for the restricted (read-mostly) planner.
 *
 * ONE source of truth for the money- and account-safe SELECT + row mapper used
 * by BOTH the editor planner (lib/editor/planner.ts) and the VA planner
 * (lib/va/planner.ts). Keeping the select here means neither route can
 * accidentally widen the payload to leak hashtags, connected accounts/tokens,
 * or pay — the projection simply never reads those columns.
 *
 * Server-only (imports storage). The row mapper `projectViewerPost` is pure and
 * exported so it can be unit-tested with plain objects.
 */
import { Prisma } from "@prisma/client";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import type {
  ViewerEditorState,
  ViewerPlanner,
  ViewerPlannerCampaign,
  ViewerPlannerPost,
} from "@/lib/planner/viewer-post";

/**
 * Prisma `select` for a restricted planner row. Deliberately OMITS:
 *   - `hashtags`, `firstComment` (posting metadata the creator owns)
 *   - `targets` / any `connectedAccount` field (account identity + tokens)
 *   - every pay / earnings / payout column
 *
 * Widening this object is the one way to leak — treat additions as a security
 * change. The reference-video columns and the creator's OWN uploaded video are
 * intentionally included (both are safe production context an editor needs).
 */
export const VIEWER_POST_SELECT = {
  id: true,
  userId: true,
  status: true,
  creativePhase: true,
  description: true,
  script: true,
  scheduledAt: true,
  publishTransport: true,
  campaignId: true,
  sortOrder: true,
  editorState: true,
  // Creator's hand-off note. Projected ONLY where the raw video url is (editor
  // and the creator's own views), see projectViewerPost.
  editorHandOffNote: true,
  // Who the note is for: an editor surface shows it only to this editor.
  editedByUserId: true,
  // Editor timing — MONEY-FREE net ms + break count.
  editNetMs: true,
  editBreakCount: true,
  referenceVideoType: true,
  referenceVideoId: true,
  referenceVideoSnapshot: true,
  video: {
    select: {
      id: true,
      filename: true,
      durationSec: true,
      storagePath: true,
      thumbnailPath: true,
    },
  },
  campaign: {
    select: {
      id: true,
      name: true,
      color: true,
      brandId: true,
      brand: { select: { id: true, brandName: true } },
    },
  },
} satisfies Prisma.ScheduledPostSelect;

/** Structural shape of a row selected with `VIEWER_POST_SELECT`. */
export interface ProjectableScheduledPost {
  id: string;
  userId: string;
  status: string;
  creativePhase: string;
  description: string | null;
  script: string | null;
  scheduledAt: Date;
  publishTransport?: string | null;
  campaignId: string | null;
  sortOrder: number | null;
  editorState: string;
  editorHandOffNote?: string | null;
  editedByUserId?: string | null;
  editNetMs: number;
  editBreakCount: number;
  referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId: string | null;
  referenceVideoSnapshot: unknown;
  video: {
    id: string;
    filename: string | null;
    durationSec: number | null;
    storagePath: string | null;
    thumbnailPath: string | null;
  } | null;
  campaign: {
    id: string;
    name: string;
    color: string | null;
    brandId: string | null;
    brand: { id: string; brandName: string | null } | null;
  } | null;
}

function coerceEditorState(raw: string): ViewerEditorState {
  return raw === "IN_PROGRESS" || raw === "DONE" ? raw : "NOT_STARTED";
}

/**
 * Who may read `handOffNote` (only when `includeVideoUrl`). Fails closed: the
 * default `{}` gives null. `creatorView` is the creator's own surface; an
 * editor surface passes the viewing (or previewed) editor's id, and the note
 * shows only on rows that editor was named on (`editedByUserId`).
 */
export interface HandOffNoteViewer {
  creatorView?: boolean;
  editorUserId?: string | null;
}

/**
 * Map ONE selected row to the wire shape. Pure + total.
 *
 * @param includeVideoUrl when true (editors), populate the raw video `url`
 *   (they download the file to edit). VAs pass false — they only ever see the
 *   thumbnail, never the raw asset.
 */
export function projectViewerPost(
  row: ProjectableScheduledPost,
  includeVideoUrl: boolean,
  noteViewer: HandOffNoteViewer = {},
): ViewerPlannerPost {
  const noteVisible =
    noteViewer.creatorView === true ||
    (!!noteViewer.editorUserId && row.editedByUserId === noteViewer.editorUserId);
  return {
    id: row.id,
    status: row.status,
    creativePhase: row.creativePhase,
    description: row.description,
    script: row.script,
    scheduledAt: row.scheduledAt.toISOString(),
    campaignId: row.campaignId,
    sortOrder: row.sortOrder,
    editorState: coerceEditorState(row.editorState),
    // MONEY-FREE editor timing — accumulated net ms + closed-break count. The
    // OPEN break (paused affordance) is NOT known here; the editor planner
    // attaches it after a separate EditBreak query.
    editNetMs: row.editNetMs,
    editBreakCount: row.editBreakCount,
    video: row.video
      ? {
          id: row.video.id,
          filename: row.video.filename,
          durationSec: row.video.durationSec,
          thumbnailUrl: getPublicUrlSafe(row.video.thumbnailPath),
          url: includeVideoUrl ? getPublicUrlSafe(row.video.storagePath) : null,
        }
      : null,
    referenceVideoType: row.referenceVideoType,
    referenceVideoId: row.referenceVideoId,
    referenceVideoSnapshot: row.referenceVideoSnapshot ?? null,
    // Same bound as the raw video url, narrowed to the NAMED editor and the
    // creator who wrote it. VA / dashboard / leader projections get no key.
    ...(includeVideoUrl
      ? { handOffNote: noteVisible ? (row.editorHandOffNote ?? null) : null }
      : {}),
  };
}

/**
 * Build the full `{ campaigns, posts }` payload from selected rows. Campaigns
 * are derived from the rows' OWN `campaign` relation (deduped) — never a
 * separate campaign query — so a staff session can only ever see the campaigns
 * their assigned creators' visible posts belong to.
 */
export function buildViewerPlanner(
  rows: ReadonlyArray<ProjectableScheduledPost>,
  includeVideoUrl: boolean,
  noteViewer: HandOffNoteViewer = {},
): ViewerPlanner {
  const posts = rows.map((r) => projectViewerPost(r, includeVideoUrl, noteViewer));

  const campaignsById = new Map<string, ViewerPlannerCampaign>();
  for (const r of rows) {
    if (!r.campaign) continue;
    if (campaignsById.has(r.campaign.id)) continue;
    campaignsById.set(r.campaign.id, {
      id: r.campaign.id,
      name: r.campaign.name,
      color: r.campaign.color,
      brandId: r.campaign.brandId,
      brand: r.campaign.brand
        ? { id: r.campaign.brand.id, brandName: r.campaign.brand.brandName }
        : null,
    });
  }

  return { campaigns: [...campaignsById.values()], posts };
}
