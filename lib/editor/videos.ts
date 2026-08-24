/**
 * Editor dashboard data — assigned students + their EDITING-phase videos.
 *
 * MONEY-SAFETY: this projection deliberately selects ONLY production fields
 * (description, script, campaign name, schedule, the uploaded video). It never
 * touches pay, earnings, payouts, targets, or any other student's data. Every
 * query here is scoped to the caller's assigned `creatorUserIds`.
 */
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { resolveDisplayImage } from "@/lib/resolve-image";

export interface EditorVideoRow {
  id: string;
  description: string;
  /** Personal script notes (not posted). */
  script: string | null;
  /** Editor sub-workflow within the EDITING phase. */
  editorState: "NOT_STARTED" | "IN_PROGRESS" | "DONE";
  scheduledAt: string;
  campaign: { id: string; name: string } | null;
  video: {
    id: string;
    filename: string;
    durationSec: number | null;
    /** Public CDN/S3 URL for the uploaded video (server-derived). */
    url: string | null;
    /** Public URL for the stored thumbnail, if one exists. */
    thumbnailUrl: string | null;
  } | null;
}

export interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  videos: EditorVideoRow[];
}

/** Safely derive a public URL for a storage path (never throws). */
function safePublicUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  try {
    return getPublicUrl(path);
  } catch {
    return null;
  }
}

/**
 * Resolve the editor's assigned students, each with their ScheduledPosts in the
 * EDITING creative phase. Returns an empty array when the editor has no
 * assignments. Students with no EDITING videos are STILL returned (empty
 * `videos`) so the dashboard can render the per-student empty state.
 */
export async function getEditorStudents(
  creatorUserIds: string[],
): Promise<EditorStudent[]> {
  if (creatorUserIds.length === 0) return [];

  const [students, posts] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: creatorUserIds } },
      select: { id: true, name: true, email: true, image: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
    prisma.scheduledPost.findMany({
      // creativePhase filter is a string literal to avoid depending on the
      // generated enum type; EDITING is an existing CreativePhase value.
      where: {
        userId: { in: creatorUserIds },
        creativePhase: "EDITING",
      },
      select: {
        id: true,
        userId: true,
        description: true,
        script: true,
        editorState: true,
        scheduledAt: true,
        campaign: { select: { id: true, name: true } },
        video: {
          select: {
            id: true,
            filename: true,
            durationSec: true,
            storagePath: true,
            thumbnailPath: true,
          },
        },
      },
      orderBy: { scheduledAt: "asc" },
    }),
  ]);

  const rowsByStudent = new Map<string, EditorVideoRow[]>();
  for (const p of posts) {
    const row: EditorVideoRow = {
      id: p.id,
      description: p.description,
      script: p.script,
      editorState: p.editorState as EditorVideoRow["editorState"],
      scheduledAt: p.scheduledAt.toISOString(),
      campaign: p.campaign,
      video: p.video
        ? {
            id: p.video.id,
            filename: p.video.filename,
            durationSec: p.video.durationSec,
            url: safePublicUrl(p.video.storagePath),
            thumbnailUrl: safePublicUrl(p.video.thumbnailPath),
          }
        : null,
    };
    const list = rowsByStudent.get(p.userId) ?? [];
    list.push(row);
    rowsByStudent.set(p.userId, list);
  }

  // `image` is resolved before it leaves the server. `User.image` is
  // dual-format: a full https URL (Google OAuth) or the BARE storage key
  // `avatars/<id>/profile.jpg` that POST /api/user/avatar writes. A bare key in
  // an <img src> resolves against the CURRENT ROUTE, 404s, and paints a
  // broken-image glyph (owner report, 2026-08-24). These rows render as avatars
  // in WorkspacePersonBreakdown and AssignedPersonCard.
  return Promise.all(
    students.map(async (s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      image: await resolveDisplayImage(s.image),
      videos: rowsByStudent.get(s.id) ?? [],
    })),
  );
}

export interface EditorStudentHead {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
}

/**
 * Resolve ONE assigned student's EDITING-phase videos. Returns null when
 * `creatorId` is not in the editor's assignment scope (IDOR guard at the
 * data layer — callers still re-check before querying).
 */
export async function getEditorStudentVideos(
  creatorUserIds: string[],
  creatorId: string,
): Promise<{ student: EditorStudentHead; videos: EditorVideoRow[] } | null> {
  if (!creatorUserIds.includes(creatorId)) return null;

  const student = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { id: true, name: true, email: true, image: true },
  });
  if (!student) return null;

  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: creatorId,
      creativePhase: "EDITING",
    },
    select: {
      id: true,
      description: true,
      script: true,
      editorState: true,
      scheduledAt: true,
      campaign: { select: { id: true, name: true } },
      video: {
        select: {
          id: true,
          filename: true,
          durationSec: true,
          storagePath: true,
          thumbnailPath: true,
        },
      },
    },
    orderBy: { scheduledAt: "asc" },
  });

  const videos: EditorVideoRow[] = posts.map((p) => ({
    id: p.id,
    description: p.description,
    script: p.script,
    editorState: p.editorState as EditorVideoRow["editorState"],
    scheduledAt: p.scheduledAt.toISOString(),
    campaign: p.campaign,
    video: p.video
      ? {
          id: p.video.id,
          filename: p.video.filename,
          durationSec: p.video.durationSec,
          url: safePublicUrl(p.video.storagePath),
          thumbnailUrl: safePublicUrl(p.video.thumbnailPath),
        }
      : null,
  }));

  return { student, videos };
}
